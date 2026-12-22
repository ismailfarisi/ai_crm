import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser as Actor } from '@/common/types/authenticated-user';
import { PERMISSIONS } from '@saas/shared';
import { SkillActorService } from '../services/skill-actor.service';
import { BusinessSpecialists } from './specialists';
import {
  learnSequence,
  needsModel,
  allowed,
  describe,
  nextRun,
  parsePlan,
  planSchema,
  type Cadence,
  type Plan,
} from './plan';
import type { SkillContext } from '../skills/skill.types';

export type Routine = {
  id: string;
  name: string;
  plan: Plan;
  cadence: Cadence | 'suggested';
  next_run: Date | null;
  failures: number;
};
type Run = {
  id: string;
  plan: Plan;
  ok: boolean;
  source: string;
  elapsed_ms: number;
  rating: boolean | null;
  created_at: Date;
};
const scope = (user: Actor) => [user.organizationId, user.id];

@Injectable()
export class BusinessService {
  constructor(
    private db: DataSource,
    private workers: BusinessSpecialists,
    private actors: SkillActorService,
  ) {}

  async routines(user: Actor) {
    const rows = await this.db.query<Routine[]>(
      'SELECT id,name,plan,cadence,next_run,failures FROM agent_routines WHERE tenant_id=$1 AND user_id=$2 ORDER BY created_at DESC',
      scope(user),
    );
    return rows.filter((r) => allowed(r.plan, user.permissions));
  }

  memories(user: Actor) {
    return this.db.query<{ id: string; note: string }[]>(
      'SELECT id,note FROM agent_memories WHERE tenant_id=$1 AND user_id=$2 ORDER BY created_at DESC',
      scope(user),
    );
  }

  async state(user: Actor) {
    const [routines, memories, history] = await Promise.all([
      this.routines(user),
      this.memories(user),
      this.db.query<Run[]>(
        `SELECT id,plan,source,ok,elapsed_ms,rating,created_at FROM agent_runs
        WHERE tenant_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 50`,
        scope(user),
      ),
    ]);
    const runs = history.filter((r) => allowed(r.plan, user.permissions));
    return {
      routines,
      memories,
      runs: runs.map((r) => ({ ...r, name: describe(r.plan) })),
      metrics: {
        runs: runs.length,
        failed: runs.filter((r) => !r.ok).length,
        helpful: runs.filter((r) => r.rating === true).length,
        poor: runs.filter((r) => r.rating === false).length,
        averageMs: Math.round(
          runs.reduce((sum, r) => sum + r.elapsed_ms, 0) / (runs.length || 1),
        ),
      },
    };
  }

  async remember(user: Actor, note: string) {
    if (!note.trim() || note.length > 400)
      throw new BadRequestException('Use 1–400 characters.');
    await this.db.query(
      'INSERT INTO agent_memories(tenant_id,user_id,note) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [...scope(user), note.trim()],
    );
  }

  async remove(user: Actor, kind: 'memory' | 'routine', id: string) {
    const table = kind === 'memory' ? 'agent_memories' : 'agent_routines';
    await this.db.query(
      'DELETE FROM ' + table + ' WHERE tenant_id=$1 AND user_id=$2 AND id=$3',
      [...scope(user), id],
    );
  }

  async save(user: Actor, plan: Plan, name: string, cadence: Cadence) {
    if (!allowed(plan, user.permissions)) throw new ForbiddenException();
    if ((cadence === 'daily' || cadence === 'heartbeat') && needsModel(plan))
      throw new BadRequestException(
        'AI summaries and drafts are manual. Schedule the inbox check instead.',
      );
    await this.db.query(
      `INSERT INTO agent_routines(tenant_id,user_id,plan,name,cadence,next_run)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,user_id,plan) DO UPDATE SET
      name=excluded.name,cadence=excluded.cadence,next_run=excluded.next_run,failures=0,fingerprint=NULL`,
      [
        ...scope(user),
        plan,
        name.trim() || describe(plan),
        cadence,
        nextRun(cadence),
      ],
    );
  }

  private async suggest(user: Actor, plan: Plan) {
    await this.db.query(
      `INSERT INTO agent_routines(tenant_id,user_id,plan,name,cadence)
      VALUES($1,$2,$3,$4,'suggested') ON CONFLICT DO NOTHING`,
      [...scope(user), plan, describe(plan)],
    );
  }

  async rate(user: Actor, id: string, helpful: boolean) {
    const [row] = await this.db.query<{ plan: Plan }[]>(
      `WITH rated AS (UPDATE agent_runs SET rating=$4
      WHERE tenant_id=$1 AND user_id=$2 AND id=$3 RETURNING plan) SELECT plan FROM rated`,
      [...scope(user), id, helpful],
    );
    if (!row) throw new NotFoundException();
    if (!helpful)
      await this.db.query(
        `UPDATE agent_routines SET cadence='paused',next_run=NULL
      WHERE tenant_id=$1 AND user_id=$2 AND plan=$3 AND cadence IN ('heartbeat','daily','suggested')
      AND (SELECT count(*) FROM agent_runs WHERE tenant_id=$1 AND user_id=$2 AND plan=$3 AND rating=false
        AND created_at>now()-interval '30 days')>=2`,
        [...scope(user), row.plan],
      );
  }

  async run(user: Actor, plan: Plan, source: string) {
    if (!allowed(plan, user.permissions)) throw new ForbiddenException();
    const start = Date.now();
    let ok = false;
    try {
      const notes = needsModel(plan)
        ? (await this.memories(user)).slice(0, 8).map((m) => m.note)
        : [];
      const output = await this.workers.execute(user, plan, notes);
      ok = true;
      return output;
    } finally {
      const args = [...scope(user), plan];
      await this.db.query(
        'INSERT INTO agent_runs(tenant_id,user_id,plan,source,elapsed_ms,ok) VALUES($1,$2,$3,$4,$5,$6)',
        [...args, source, Date.now() - start, ok],
      );
      // Learn only approved step types and filters. Never persist mail bodies,
      // model responses or executable code as a reusable skill.
      if (ok && source !== 'schedule') {
        const history = await this.db.query<Pick<Run, 'plan' | 'created_at'>[]>(
          `SELECT plan,created_at FROM agent_runs
          WHERE tenant_id=$1 AND user_id=$2 AND source<>'schedule' AND ok AND rating IS DISTINCT FROM false
          AND created_at>now()-interval '30 days' ORDER BY created_at DESC LIMIT 50`,
          scope(user),
        );
        const same = history.filter(
          (r) =>
            describe(r.plan) === describe(plan) &&
            r.plan.search === plan.search,
        );
        if (same.length >= 3) await this.suggest(user, plan);
        const sequence = learnSequence(history);
        if (sequence && allowed(sequence, user.permissions))
          await this.suggest(user, sequence);
      }
    }
  }

  async command(user: Actor, message: string, source: string) {
    const input = message.trim().replace(/[.!?]+$/, '');
    if (/^remember\s+/i.test(input)) {
      await this.remember(user, input.replace(/^remember\s+/i, ''));
      return 'Saved for future drafts. Review or remove it in Assistant → Routines.';
    }
    if (/^recall (?:my )?(?:memory|preferences)$/i.test(input))
      return (
        (await this.memories(user)).map((m) => m.note).join('\n') ||
        'No preferences saved.'
      );
    let plan: Plan | null;
    if (/^run (?:routine|skill) /i.test(input)) {
      const name = input.replace(/^run (?:routine|skill) /i, '').toLowerCase();
      const matches = (await this.routines(user)).filter(
        (r) =>
          r.name.toLowerCase() === name &&
          ['daily', 'heartbeat', 'manual'].includes(r.cadence),
      );
      if (matches.length !== 1)
        return 'Choose a unique active routine in Assistant → Routines.';
      plan = planSchema.parse(matches[0].plan);
    } else if (/^repeat (?:my )?last (?:check|briefing)$/i.test(input)) {
      const last = (await this.state(user)).runs.find(
        (r) => r.ok && r.source !== 'schedule',
      );
      if (!last) return 'No previous check available.';
      plan = last.plan;
    } else plan = parsePlan(input, user.permissions);
    if (!plan) return null;
    if (/every morning|each morning|every 15 minutes|كل صباح/i.test(input)) {
      if (!allowed(plan, user.permissions)) throw new ForbiddenException();
      if (needsModel(plan))
        return 'Schedule the inbox check without drafting or summarizing. AI writing runs manually.';
      await this.suggest(user, plan);
      return 'Review the routine in Assistant → Routines and choose its schedule. Existing schedules are unchanged.';
    }
    return (await this.run(user, plan, source)).text;
  }

  recognizes(provider: string, sender: string, text: string, voice = false) {
    if (!(
      provider === 'WHATSAPP_META' ||
      (provider === 'TELEGRAM' && /^\d+$/.test(sender))
    ))
      return false;
    return (
      voice ||
      /^(remember |recall |repeat |run (routine|skill) )/i.test(text.trim()) ||
      !!parsePlan(text, [
        PERMISSIONS.EMAIL_READ,
        PERMISSIONS.QUOTE_READ,
        PERMISSIONS.INVOICE_READ,
      ])
    );
  }

  async channel(ctx: SkillContext) {
    if (!this.recognizes(ctx.provider, ctx.senderIdentifier, ctx.message))
      return null;
    if (!ctx.permissions.includes(PERMISSIONS.ASSISTANT_USE))
      return 'Assistant access required.';
    try {
      const actor = await this.actors.forContext(ctx);
      if (!actor.permissions.includes(PERMISSIONS.ASSISTANT_USE))
        return 'Assistant access required.';
      const reply = await this.command(actor, ctx.message, ctx.provider);
      return reply && reply.length > 3500
        ? reply.slice(0, 3450) + '… Open Routines for the full check.'
        : reply;
    } catch (error) {
      return error instanceof ForbiddenException
        ? 'You do not have access to this check.'
        : 'The check failed. Please retry in Assistant → Routines.';
    }
  }
}
