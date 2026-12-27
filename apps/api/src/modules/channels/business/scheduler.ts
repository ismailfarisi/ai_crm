import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { SUSPENDED_IDS } from '@/modules/organizations/suspension';
import { TenantContextService } from '@/common/context/tenant-context.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { SkillActorService } from '../services/skill-actor.service';
import { BusinessService, type Routine } from './business.service';
import { needsModel, nextRun, planSchema } from './plan';

type Due = Routine & {
  tenant_id: string;
  user_id: string;
  fingerprint: string | null;
};
@Injectable()
export class BusinessScheduler {
  private logger = new Logger(BusinessScheduler.name);
  private busy = false;
  private cleanupAt = 0;
  constructor(
    private db: DataSource,
    private context: TenantContextService,
    private actors: SkillActorService,
    private agent: BusinessService,
    private bell: NotificationsService,
  ) {}

  @Cron('0 * * * * *')
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const rows = await this.context.runAsSystem(() =>
        this.db.query<Due[]>(`
        SELECT * FROM agent_routines WHERE next_run<=now() AND cadence IN ('daily','heartbeat')
        AND tenant_id NOT IN (${SUSPENDED_IDS})
        ORDER BY next_run LIMIT 100`),
      );
      for (const row of rows) {
        try {
          await this.context.runWithTenant(row.tenant_id, () =>
            this.check(row),
          );
        } catch {
          this.logger.warn('Could not process routine ' + row.id);
        }
      }
      if (Date.now() >= this.cleanupAt) {
        await this.context.runAsSystem(() =>
          this.db.query(
            "DELETE FROM agent_runs WHERE created_at<now()-interval '90 days'",
          ),
        );
        this.cleanupAt = Date.now() + 86400000;
      }
    } finally {
      this.busy = false;
    }
  }

  private async check(row: Due) {
    if (row.cadence !== 'daily' && row.cadence !== 'heartbeat') return;
    const args = [row.tenant_id, row.user_id, row.id];
    const where = 'tenant_id=$1 AND user_id=$2 AND id=$3 AND next_run=$4';
    const next = nextRun(row.cadence);
    const claimed = await this.db.query(
      `WITH c AS (UPDATE agent_routines SET next_run=$5 WHERE tenant_id=$1 AND user_id=$2 AND id=$3 AND next_run<=now() AND cadence=$4 RETURNING id) SELECT id FROM c`,
      [...args, row.cadence, next],
    );
    if (!claimed.length) return;
    try {
      const actor = await this.actors.forContext({
        organizationId: row.tenant_id,
        userId: row.user_id,
      });
      const plan = planSchema.parse(row.plan);
      if (needsModel(plan)) throw new Error('Manual only');
      const output = await this.agent.run(actor, plan, 'schedule');
      const digest = createHash('sha256').update(output.text).digest('hex');
      if (
        row.cadence === 'daily' ||
        (output.signals > 0 && digest !== row.fingerprint)
      ) {
        // Re-run from the link under current permissions. No private mail in bell previews.
        const count = await this.bell.notifyUsers(
          row.tenant_id,
          [row.user_id],
          {
            type: 'AUTOMATION',
            entityId: row.id,
            entityType: 'AGENT_ROUTINE',
            title:
              row.cadence === 'daily'
                ? 'Your morning briefing is ready'
                : 'Your business check changed',
            body:
              output.signals +
              ' matching items. Open to review the latest results.',
            link: '/assistant/routines?run=' + row.id,
          },
        );
        if (!count) throw new Error('Bell unavailable');
      }
      await this.db.query(
        `UPDATE agent_routines SET fingerprint=$5,failures=0 WHERE ${where}`,
        [...args, next, digest],
      );
    } catch {
      await this.db.query(
        `UPDATE agent_routines SET failures=failures+1,
        cadence=CASE WHEN failures>=2 THEN 'paused' ELSE cadence END,
        next_run=CASE WHEN failures>=2 THEN NULL ELSE now()+interval '10 minutes' END
        WHERE ${where}`,
        [...args, next],
      );
    }
  }
}
