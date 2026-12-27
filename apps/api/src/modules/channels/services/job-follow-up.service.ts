import { createHash } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThan, MoreThan, Repository } from 'typeorm';
import {
  addCalendarDays,
  DEFAULT_WORK_WEEK,
  documentDay,
  elapsedMinutes,
  DOCUMENT_TIME_ZONE,
  isWorkingDay,
  nextWorkingTime,
  oneWorkingDayLater,
  PERMISSIONS,
  SYSTEM_ROLES,
  type EditJobFollowUpPayload,
  type JobFollowUpDto,
  type JobFollowUpsDto,
  type WorkOrderDto,
  type WorkOrderQueryPayload,
  type WorkWeek,
  formatDisplayDate,
} from '@saas/shared';
import { notSuspended } from '@/modules/organizations/suspension';
import { TenantContextService } from '@/common/context/tenant-context.service';
import type { AppConfig } from '@/config/configuration';
import { AiService } from '../../ai/ai.service';
import { generateChecked } from '../../ai/generate-checked';
import { quietUntil } from '../../approval-notifications/approval-notice.logic';
import {
  approvalRecipients,
  notificationPreferencesOf,
} from '../../approval-notifications/approval-recipients';
import { NotificationsService } from '../../notifications/notifications.service';
import { Organization } from '../../organizations/entities/organization.entity';
import {
  ProductionService,
  type OperationPace,
} from '../../production/production.service';
import type { ChannelsService } from '../channels.service';
import {
  ChannelConfig,
  ChannelProviderType,
} from '../entities/channel-config.entity';
import { ChannelConversation } from '../entities/channel-conversation.entity';
import { ChannelMessage } from '../entities/channel-message.entity';
import { JobFollowUp, type JobHealth } from '../entities/job-follow-up.entity';
import { StaffChannelIdentity } from '../entities/staff-channel-identity.entity';
import type {
  OutboundPayload,
  ReplyButton,
} from '../interfaces/channel-driver.interface';
import { CHANNEL_SENDER } from '../skills/channel-sender.token';
import {
  insideWhatsAppWindow,
  lastWhatsAppMessageFrom,
} from '../whatsapp-window';
import { ChannelCryptoService } from './channel-crypto.service';
import { ChannelIdempotencyService } from './channel-idempotency.service';
import { forecastJob, paceOf, type JobForecast } from './job-forecast';
import {
  JOB_PLAN_FEATURE,
  JOB_REPLY_FEATURE,
  planRequest,
  replyRequest,
  type JobPlan,
  type ReadReply,
} from './job-follow-up.ai';

const HOUR_MS = 60 * 60 * 1000;
/** Jobs planned in one model call; the rest wait for the next sweep. */
const PLAN_BATCH = 15;
const MAX_PLAN_HOURS = 7 * 24;
/** Limits the model cannot talk its way past. */
const MIN_GAP_MS = 2 * HOUR_MS;
const MAX_ASKS_PER_PERSON_PER_DAY = 5;
/** From this hour (DOCUMENT_TIME_ZONE) the owner gets the day's report. */
const REPORT_HOUR = 20;
/** Telegram and WhatsApp refuse a message over 4096 characters. */
const MAX_REPORT_CHARS = 3500;
/** Managers take turns by how often each was asked over this many days. */
const TURN_DAYS = 7;
/** After an AI failure (budget, outage) the organisation is left alone this long. */
const AI_BACKOFF_MS = HOUR_MS;

/** Finished jobs older than this no longer say how long a step takes. */
const PACE_DAYS = 180;
/** Questions for the same person this close to due go in the same message. */
const BUNDLE_AHEAD_MS = 2 * HOUR_MS;
const MAX_BUNDLE = 5;
/** Meta allows a filled-in template 1024 characters. */
const MAX_BUNDLE_CHARS = 850;
/** After "Delayed" or "Blocked", a message this soon is read as the reason. */
const DETAILS_MS = 2 * HOUR_MS;
/** How long managers' chats wait for that reason, so they get one message. */
const REASON_WAIT_MS = 2 * 60 * 1000;
/** What "ask now" sends when the AI had no question planned. */
const DEFAULT_QUESTION = 'How is this job going, and will it be ready on time?';

/** One-tap answers. The label is what the row keeps as the reply. */
const TAPS: Record<string, { label: string; health: JobHealth; said: string }> =
  {
    ok: { label: 'On track', health: 'ON_TRACK', said: 'On track.' },
    late: {
      label: 'Delayed',
      health: 'AT_RISK',
      said: 'Delayed. No reason given yet.',
    },
    stuck: {
      label: 'Blocked',
      health: 'BLOCKED',
      said: 'Blocked. No reason given yet.',
    },
  };
const TAP_ID = /^follow-up:([0-9a-f-]{36}):(ok|late|stuck)$/;
const TAP_LABELS = Object.values(TAPS).map((t) => t.label);

const tapsFor = (row: JobFollowUp, prefix = ''): ReplyButton[] =>
  Object.entries(TAPS).map(([code, tap]) => ({
    id: `follow-up:${row.id}:${code}`,
    label: prefix + tap.label,
  }));

/** Chats that can carry a question. Telegram first: free, and no 24-hour rule. */
const FOLLOW_UP_PROVIDERS = [
  ChannelProviderType.TELEGRAM,
  ChannelProviderType.WHATSAPP_META,
];

interface FollowUpChannel {
  provider: ChannelProviderType;
  /** Approved WhatsApp template, for staff who last wrote over 24 hours ago. */
  template?: { name: string; language: string };
}

export interface FollowUpAnswer extends ReadReply {
  woNumber: string;
  operationLabel: string | null;
}

export interface FollowUpReply {
  answers: FollowUpAnswer[];
  /** Jobs they were asked about and have not answered yet. */
  waiting: string[];
  /** Jobs whose reply was kept as written, because the AI could not read it. */
  unread?: string[];
}

interface Asked {
  row: JobFollowUp;
  job: WorkOrderDto;
}

interface Reachable {
  channel: FollowUpChannel;
  identity: StaffChannelIdentity;
}

/** The calendar day and hour where the business is. */
export function localDayAndHour(at: Date): { day: string; hour: number } {
  const [day, hour] = new Intl.DateTimeFormat('sv-SE', {
    timeZone: DOCUMENT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  })
    .format(at)
    .split(' ');
  return { day, hour: Number(hour) };
}

/** Changes when the board does, not as a clock runs. */
export function boardState(job: WorkOrderDto): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        job.status,
        job.dueDate,
        job.operations.map((op) => [op.id, op.status, op.operatorId]),
      ]),
    )
    .digest('hex');
}

const currentOperation = (job: WorkOrderDto) =>
  job.operations.find((op) => op.status === 'RUNNING') ??
  job.operations.find(
    (op) => op.status === 'PENDING' || op.status === 'PAUSED',
  );

const isActive = (job: WorkOrderDto) =>
  job.status === 'RELEASED' || job.status === 'IN_PROGRESS';

const roundPace = (pace: OperationPace | null) =>
  pace ? Math.round(pace.ratio * 100) / 100 : null;

const ALREADY_ASKED = 'This question has already been asked or closed.';

const aboutJob = (job: WorkOrderDto) => `${job.woNumber} (${job.description})`;

/** One job reads as a plain question; several as a numbered list. */
function questionMessage(asks: Asked[]): {
  body: string;
  blanks: [string, string];
  buttons: ReplyButton[][];
} {
  if (asks.length === 1) {
    const [{ row, job }] = asks;
    return {
      body: `${aboutJob(job)}\n${row.question}`,
      blanks: [aboutJob(job), row.question!],
      buttons: [tapsFor(row)],
    };
  }
  const list = asks.map(
    ({ row, job }, i) => `${i + 1}. ${aboutJob(job)}: ${row.question}`,
  );
  return {
    body: `About ${asks.length} jobs. You can answer them all in one message.\n\n${list.join('\n\n')}`,
    blanks: [`${asks.length} jobs`, list.join(' ')],
    buttons: asks.map(({ row }, i) => tapsFor(row, `${i + 1}. `)),
  };
}

function toDto(
  row: JobFollowUp,
  job: WorkOrderDto,
  names: Map<string, string>,
  forecast?: JobForecast,
): JobFollowUpDto {
  return {
    id: row.id,
    workOrderId: job.id,
    woNumber: job.woNumber,
    description: job.description,
    dueDate: job.dueDate,
    status: row.status as JobFollowUpDto['status'],
    question: row.question,
    askAt: row.askAt.toISOString(),
    reason: row.reason,
    edited: row.edited,
    person:
      (row.userId
        ? names.get(row.userId)
        : (currentOperation(job)?.assignee ?? job.assignee)?.name) ?? null,
    askedAt: row.askedAt?.toISOString() ?? null,
    health: row.health,
    summary: row.summary,
    answeredAt: row.answeredAt?.toISOString() ?? null,
    likelyFinish: forecast?.late ? forecast.finish : null,
  };
}

const errorText = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/**
 * Keeps track of production jobs by asking the people doing them.
 *
 * There is no fixed interval. The AI looks at each job once, picks the moment
 * a question is worth asking and writes it; the sweep only waits for that
 * moment. A reply, a silence or a change on the board closes the plan, and
 * the AI plans again from what is now known.
 */
@Injectable()
export class JobFollowUpService {
  private readonly logger = new Logger(JobFollowUpService.name);
  private readonly aiBackoff = new Map<string, number>();

  constructor(
    private readonly production: ProductionService,
    private readonly ai: AiService,
    private readonly notifications: NotificationsService,
    private readonly crypto: ChannelCryptoService,
    private readonly tenantContext: TenantContextService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly once: ChannelIdempotencyService,
    // ChannelsService depends, via the command service, on this one.
    private readonly moduleRef: ModuleRef,
    @InjectRepository(JobFollowUp)
    private readonly followUps: Repository<JobFollowUp>,
    @InjectRepository(ChannelConfig)
    private readonly configs: Repository<ChannelConfig>,
    @InjectRepository(StaffChannelIdentity)
    private readonly identities: Repository<StaffChannelIdentity>,
    @InjectRepository(ChannelMessage)
    private readonly messages: Repository<ChannelMessage>,
    @InjectRepository(ChannelConversation)
    private readonly conversations: Repository<ChannelConversation>,
  ) {}

  /** How often plans are looked at, not how often anyone is asked. */
  @Cron(CronExpression.EVERY_5_MINUTES, {
    name: 'job-follow-ups',
    waitForCompletion: true,
  })
  async sweep(now: Date = new Date()): Promise<void> {
    // A cron has no request behind it, so row-level security hides every row
    // unless the read is marked as system and the work as one tenant's.
    const configs = await this.tenantContext.runAsSystem(() =>
      this.configs.find({
        where: {
          isEnabled: true,
          provider: In(FOLLOW_UP_PROVIDERS),
          organizationId: notSuspended(),
        },
      }),
    );
    for (const orgId of new Set(configs.map((c) => c.organizationId))) {
      try {
        await this.tenantContext.runWithTenant(orgId, () =>
          this.sweepOrg(
            orgId,
            configs.filter((c) => c.organizationId === orgId),
            now,
          ),
        );
      } catch (err) {
        this.logger.warn(
          `Job follow-ups for ${orgId} failed: ${errorText(err)}`,
        );
      }
    }
  }

  private async sweepOrg(
    orgId: string,
    configs: ChannelConfig[],
    now: Date,
  ): Promise<void> {
    const channels = this.enabledChannels(configs);
    if (!channels.length) return;

    const jobs = (
      await Promise.all(
        (['RELEASED', 'IN_PROGRESS'] as const).map((status) =>
          this.production.list(
            orgId,
            { status } as WorkOrderQueryPayload,
            false,
          ),
        ),
      )
    ).flat();

    await this.reportSilentTaps(orgId, jobs, now);
    const week = await this.workWeek(orgId);
    await this.closeFinished(orgId, jobs, week, now);
    // Before planning, so an AI outage does not cost the owner the report.
    const forecasts = await this.forecasts(orgId, jobs, week, now);
    await this.sendNightlyReport(orgId, channels, jobs, forecasts.byJob, now);
    await this.warnLate(orgId, jobs, forecasts, week, now);
    await this.plan(orgId, jobs, forecasts, week, now);
    await this.askDue(orgId, channels, jobs, week, now);
  }

  /** When each job should finish, from its work left and how steps really run. */
  private async forecasts(
    orgId: string,
    jobs: WorkOrderDto[],
    week: WorkWeek,
    now: Date,
  ): Promise<{
    paces: OperationPace[];
    byJob: Map<string, JobForecast>;
    health: Map<string, JobHealth>;
  }> {
    const paces = jobs.length
      ? await this.production.operationPace(
          orgId,
          new Date(now.getTime() - PACE_DAYS * 24 * HOUR_MS),
        )
      : [];
    const said: Array<{
      job: string;
      health: JobHealth;
      finish: string | null;
    }> = jobs.length
      ? await this.followUps.query(
          `SELECT DISTINCT ON ("work_order_id") "work_order_id" AS "job", "health",
                  "expected_finish"::text AS "finish"
             FROM "job_follow_ups"
            WHERE "tenant_id" = $1 AND "status" = 'ANSWERED' AND "work_order_id" = ANY($2::uuid[])
            ORDER BY "work_order_id", "created_at" DESC`,
          [orgId, jobs.map((j) => j.id)],
        )
      : [];
    const byJob = new Map<string, JobForecast>();
    for (const job of jobs) {
      const last = said.find((s) => s.job === job.id);
      if (last?.health === 'DONE') continue;
      const forecast = forecastJob(job, paces, week, now, last?.finish ?? null);
      if (forecast) byJob.set(job.id, forecast);
    }
    return {
      paces,
      byJob,
      health: new Map(said.map((s) => [s.job, s.health])),
    };
  }

  /**
   * Tells managers about a job that will miss its due date before anyone has
   * said so. Once per due date, in working hours; a job staff already called
   * late or blocked is known.
   */
  private async warnLate(
    orgId: string,
    jobs: WorkOrderDto[],
    forecasts: {
      byJob: Map<string, JobForecast>;
      health: Map<string, JobHealth>;
    },
    week: WorkWeek,
    now: Date,
  ): Promise<void> {
    if (nextWorkingTime(week, now) !== now) return;
    for (const job of jobs) {
      const forecast = forecasts.byJob.get(job.id);
      const health = forecasts.health.get(job.id);
      if (!forecast?.late || health === 'AT_RISK' || health === 'BLOCKED') {
        continue;
      }
      const due = documentDay(job.dueDate!);
      const summary = forecast.saidByStaff
        ? `It is due ${formatDisplayDate(due)}, but staff expect to finish on ${formatDisplayDate(forecast.finish)}.`
        : `It is due ${formatDisplayDate(due)}, but the work left should take until about ${formatDisplayDate(forecast.finish)}.`;
      try {
        await this.once.runOnce(orgId, `job-late:${job.id}:${due}`, () =>
          this.tellManagers(orgId, job, 'likely to be late', summary, null),
        );
      } catch (err) {
        this.logger.warn(
          `Late warning for ${job.woNumber} failed: ${errorText(err)}`,
        );
      }
    }
  }

  /**
   * The day's progress report, to each owner on the chat they linked. Once a
   * day: a sweep missed at the hour is made up later the same evening.
   */
  private async sendNightlyReport(
    orgId: string,
    channels: FollowUpChannel[],
    jobs: WorkOrderDto[],
    forecasts: Map<string, JobForecast>,
    now: Date,
  ): Promise<void> {
    const { day, hour } = localDayAndHour(now);
    if (hour < REPORT_HOUR || !jobs.length) return;
    try {
      await this.once.runOnce(orgId, `job-report:${day}`, async () => {
        const owners: Array<{ id: string }> = await this.followUps.query(
          `SELECT DISTINCT u."id" FROM "users" u
             JOIN "user_roles" ur ON ur."userId" = u."id"
             JOIN "roles" r ON r."id" = ur."roleId"
            WHERE u."tenant_id" = $1 AND u."isActive" AND r."slug" = $2`,
          [orgId, SYSTEM_ROLES.OWNER],
        );
        if (!owners.length) return;
        const report = await this.buildReport(orgId, jobs, forecasts);
        await this.tell(
          orgId,
          channels,
          owners.map((o) => o.id),
          report.text,
          [
            'Daily progress report',
            `${report.headline}. Reply "progress report" for the details.`,
          ],
        );
      });
    } catch (err) {
      this.logger.warn(
        `Nightly job report for ${orgId} failed: ${errorText(err)}`,
      );
    }
  }

  private async workWeek(orgId: string): Promise<WorkWeek> {
    const org = await this.followUps.manager
      .getRepository(Organization)
      .findOne({ where: { id: orgId }, select: { id: true, workWeek: true } });
    return org?.workWeek ?? DEFAULT_WORK_WEEK;
  }

  /** Closes open rows that no longer need an answer, so the job is planned anew. */
  private async closeFinished(
    orgId: string,
    jobs: WorkOrderDto[],
    week: WorkWeek,
    now: Date,
  ): Promise<void> {
    const byId = new Map(jobs.map((j) => [j.id, j]));
    const open = await this.openRows(orgId);
    for (const row of open) {
      const job = byId.get(row.workOrderId);
      if (row.status === 'ASKED') {
        if (!job) await this.close(row, 'SKIPPED');
        else if (now > oneWorkingDayLater(week, row.askedAt!)) {
          await this.close(row, 'NO_REPLY');
        }
        continue;
      }
      const lookAgain = row.question === null && row.askAt <= now;
      // A question a person wrote is asked whatever the board did since.
      const moved = !row.edited && !!job && boardState(job) !== row.boardState;
      if (!job || lookAgain || moved) {
        await this.close(row, 'SKIPPED');
      }
    }
  }

  private async plan(
    orgId: string,
    jobs: WorkOrderDto[],
    forecasts: { paces: OperationPace[]; byJob: Map<string, JobForecast> },
    week: WorkWeek,
    now: Date,
  ): Promise<void> {
    if ((this.aiBackoff.get(orgId) ?? 0) > now.getTime()) return;
    const open = new Set(
      (await this.openRows(orgId)).map((r) => r.workOrderId),
    );
    const batch = jobs.filter((j) => !open.has(j.id)).slice(0, PLAN_BATCH);
    if (!batch.length) return;
    if (!(await this.ai.isConfigured(orgId))) return;

    const history = await this.followUps.find({
      where: {
        tenantId: orgId,
        workOrderId: In(batch.map((j) => j.id)),
        status: In(['ANSWERED', 'NO_REPLY']),
      },
      order: { createdAt: 'DESC' },
      take: 200,
    });

    let planned: { plans: JobPlan[]; model: string };
    try {
      planned = await this.askForPlans(
        orgId,
        batch,
        history,
        forecasts,
        week,
        now,
      );
    } catch (err) {
      this.aiBackoff.set(orgId, now.getTime() + AI_BACKOFF_MS);
      throw err;
    }

    for (const job of batch) {
      const plan = planned.plans.find((p) => p.job === job.woNumber);
      const question = plan?.ask ? plan.question.trim().slice(0, 400) : '';
      // A job the model left out is looked at again tomorrow, not every sweep.
      const wait = plan
        ? Math.min(MAX_PLAN_HOURS, Math.max(0, plan.hoursFromNow))
        : 24;
      // Nothing to ask: at least an hour, or it would be planned every sweep.
      let at = now.getTime() + (question ? wait : Math.max(1, wait)) * HOUR_MS;
      const lastAsked = history.find((h) => h.workOrderId === job.id)?.askedAt;
      if (lastAsked) at = Math.max(at, lastAsked.getTime() + MIN_GAP_MS);
      await this.followUps
        .createQueryBuilder()
        .insert()
        .values({
          tenantId: orgId,
          workOrderId: job.id,
          status: 'PLANNED',
          askAt: nextWorkingTime(week, new Date(at)),
          question: question || null,
          reason: plan?.reason.slice(0, 400) ?? null,
          boardState: boardState(job),
          model: planned.model,
        })
        .orIgnore()
        .execute();
    }
  }

  private async askForPlans(
    orgId: string,
    jobs: WorkOrderDto[],
    history: JobFollowUp[],
    forecasts: { paces: OperationPace[]; byJob: Map<string, JobForecast> },
    week: WorkWeek,
    now: Date,
  ): Promise<{ plans: JobPlan[]; model: string }> {
    const day = (iso: string | null) => (iso ? documentDay(iso) : null);
    const { options, check } = planRequest(
      jobs.map((job) => ({
        job: job.woNumber,
        description: job.description,
        quantity: job.qty,
        due: day(job.dueDate),
        likelyFinish: forecasts.byJob.get(job.id)?.finish ?? null,
        likelyLate: forecasts.byJob.get(job.id)?.late ?? false,
        person:
          currentOperation(job)?.assignee?.name ?? job.assignee?.name ?? null,
        steps: job.operations.map((op) => ({
          name: op.label,
          status: op.status,
          estimatedMinutes: op.estimatedSetupMinutes + op.estimatedRunMinutes,
          usualPace: roundPace(paceOf(forecasts.paces, job, op)),
          minutesSpent:
            op.actualMinutes +
            (op.runningSince ? elapsedMinutes(op.runningSince, now) : 0),
        })),
        earlier: history
          .filter((h) => h.workOrderId === job.id)
          .slice(0, 4)
          .map((h) => ({
            askedAt: h.askedAt,
            question: h.question,
            outcome: h.status as 'ANSWERED' | 'NO_REPLY',
            health: h.health,
            said: h.summary,
            expectedFinish: h.expectedFinish,
          })),
      })),
      week,
      now,
    );
    const { data, model } = await generateChecked(
      this.ai,
      JOB_PLAN_FEATURE,
      options,
      { organizationId: orgId },
      check,
    );
    return { ...data, model };
  }

  private async askDue(
    orgId: string,
    channels: FollowUpChannel[],
    jobs: WorkOrderDto[],
    week: WorkWeek,
    now: Date,
  ): Promise<void> {
    if (nextWorkingTime(week, now) !== now) return;

    const planned: Asked[] = (await this.openRows(orgId)).flatMap((row) => {
      const job = jobs.find((j) => j.id === row.workOrderId);
      return row.status === 'PLANNED' && row.question && job
        ? [{ row, job }]
        : [];
    });
    const due = planned.filter(({ row }) => row.askAt <= now);
    if (!due.length) return;
    const soon = planned.filter(
      ({ row }) =>
        row.askAt > now &&
        // A person picked that time, so it stands.
        !row.edited &&
        row.askAt.getTime() <= now.getTime() + BUNDLE_AHEAD_MS,
    );
    await this.deliver(orgId, channels, due, soon, now, false);
  }

  /**
   * One message per person, whatever the number of jobs. Anyone a message
   * cannot reach is passed over and their jobs go to the next in line.
   * Returns the ids of the questions that were sent.
   */
  private async deliver(
    orgId: string,
    channels: FollowUpChannel[],
    due: Asked[],
    soon: Asked[],
    now: Date,
    /** Someone pressed "ask now", so the limits on asking are set aside. */
    byHand: boolean,
  ): Promise<Set<string>> {
    const sent = new Set<string>();
    const unreachable = new Set<string>();
    let waiting = due;
    while (waiting.length) {
      const groups = new Map<string, Reachable & { asks: Asked[] }>();
      const isDue = new Set(waiting.map((a) => a.row.id));
      for (const ask of [...waiting, ...soon]) {
        if (sent.has(ask.row.id)) continue;
        const who = await this.whoToAsk(
          orgId,
          channels,
          ask.job,
          unreachable,
          now,
          byHand,
        );
        const group = who && groups.get(who.identity.id);
        if (group) group.asks.push(ask);
        else if (who && isDue.has(ask.row.id)) {
          groups.set(who.identity.id, { ...who, asks: [ask] });
        } else if (isDue.has(ask.row.id) && !byHand) {
          await this.postpone(ask.row, now);
        }
      }
      waiting = [];
      for (const { channel, identity, asks } of groups.values()) {
        const claimed: Asked[] = [];
        let length = 0;
        for (const ask of asks) {
          length += aboutJob(ask.job).length + ask.row.question!.length + 5;
          if (
            claimed.length &&
            (claimed.length === MAX_BUNDLE || length > MAX_BUNDLE_CHARS)
          ) {
            if (isDue.has(ask.row.id)) await this.postpone(ask.row, now);
            continue;
          }
          // Claimed before sending, so two API processes cannot both ask.
          const claim = await this.followUps.update(
            { id: ask.row.id, tenantId: orgId, status: 'PLANNED' },
            {
              status: 'ASKED',
              askedAt: now,
              userId: identity.userId,
              provider: identity.provider,
            },
          );
          if (claim.affected) claimed.push(ask);
        }
        if (!claimed.length) continue;
        const { body, blanks, buttons } = questionMessage(claimed);
        if (await this.send(orgId, channel, identity, body, blanks, buttons)) {
          for (const { row } of claimed) sent.add(row.id);
          continue;
        }
        unreachable.add(identity.id);
        for (const { row } of claimed) {
          await this.followUps.update(
            { id: row.id, tenantId: orgId },
            { status: 'PLANNED', askedAt: null, userId: null, provider: null },
          );
        }
        waiting.push(...claimed.filter((a) => isDue.has(a.row.id)));
      }
    }
    return sent;
  }

  private async postpone(row: JobFollowUp, now: Date): Promise<void> {
    await this.followUps.update(
      { id: row.id, tenantId: row.tenantId, status: 'PLANNED' },
      { askAt: new Date(now.getTime() + HOUR_MS) },
    );
  }

  /**
   * Whoever the step, or else the job, was given to; then the last person to
   * run the step; then people who can update work orders, taking turns.
   * Anyone on leave is passed over, and whoever left the last question
   * unanswered goes to the back.
   */
  private async whoToAsk(
    orgId: string,
    channels: FollowUpChannel[],
    job: WorkOrderDto,
    unreachable: Set<string>,
    now: Date,
    byHand: boolean,
  ): Promise<Reachable | null> {
    const step = currentOperation(job);
    const managers = await approvalRecipients(this.followUps.manager, orgId, [
      PERMISSIONS.WORK_ORDER_UPDATE,
    ]);
    let userIds = await this.atWork(
      orgId,
      [
        ...new Set([
          step?.assignee?.id ?? job.assignee?.id,
          step?.operatorId,
          ...(await this.leastAskedFirst(orgId, managers, now)),
        ]),
      ].filter((id): id is string => !!id),
      now,
    );
    const [last] = await this.followUps.find({
      where: {
        tenantId: orgId,
        workOrderId: job.id,
        status: In(['ANSWERED', 'NO_REPLY']),
      },
      order: { createdAt: 'DESC' },
      take: 1,
    });
    if (last?.status === 'NO_REPLY' && last.userId) {
      userIds = [
        ...userIds.filter((id) => id !== last.userId),
        ...userIds.filter((id) => id === last.userId),
      ];
    }
    if (!userIds.length) return null;

    const identities = await this.identities.find({
      where: {
        organizationId: orgId,
        userId: In(userIds),
        provider: In(channels.map((c) => c.provider)),
      },
      order: { createdAt: 'ASC' },
    });
    for (const userId of userIds) {
      const theirs = identities.filter(
        (i) => i.userId === userId && !unreachable.has(i.id),
      );
      if (!theirs.length) continue;
      if (!byHand && !(await this.canAsk(orgId, userId, now))) continue;
      for (const channel of channels) {
        const identity = theirs.find((i) => i.provider === channel.provider);
        if (identity && !(await this.isMidCommand(orgId, identity, now))) {
          return { channel, identity };
        }
      }
    }
    return null;
  }

  private async leastAskedFirst(
    orgId: string,
    userIds: string[],
    now: Date,
  ): Promise<string[]> {
    const rows: Array<{ id: string; asked: number }> =
      await this.followUps.query(
        `SELECT "user_id" AS "id", count(DISTINCT "asked_at")::int AS "asked" FROM "job_follow_ups"
          WHERE "tenant_id" = $1 AND "user_id" = ANY($2::uuid[]) AND "asked_at" > $3
          GROUP BY "user_id"`,
        [orgId, userIds, new Date(now.getTime() - TURN_DAYS * 24 * HOUR_MS)],
      );
    const asked = new Map(rows.map((r) => [r.id, r.asked]));
    return [...userIds].sort(
      (a, b) => (asked.get(a) ?? 0) - (asked.get(b) ?? 0),
    );
  }

  /** `userIds` in the same order, without people who left or are on leave today. */
  private async atWork(
    orgId: string,
    userIds: string[],
    now: Date,
  ): Promise<string[]> {
    const rows: Array<{ id: string }> = await this.followUps.query(
      `SELECT u."id" FROM "users" u
        WHERE u."tenant_id" = $1 AND u."id" = ANY($2::uuid[]) AND u."isActive"
          AND NOT EXISTS (
            SELECT 1 FROM "leave_records" l
              JOIN "employees" e ON e."id" = l."employee_id"
             WHERE l."tenant_id" = $1 AND e."user_id" = u."id" AND e."deletedAt" IS NULL
               AND $3::date BETWEEN l."start_date" AND l."end_date")`,
      [orgId, userIds, documentDay(now)],
    );
    const here = new Set(rows.map((r) => r.id));
    return userIds.filter((id) => here.has(id));
  }

  /** One unanswered message at a time, and a daily cap. */
  private async canAsk(
    orgId: string,
    userId: string,
    now: Date,
  ): Promise<boolean> {
    const today = await this.followUps.find({
      where: {
        tenantId: orgId,
        userId,
        askedAt: MoreThan(new Date(now.getTime() - 24 * HOUR_MS)),
      },
    });
    return (
      // One message can ask about several jobs; they share its time.
      new Set(today.map((r) => r.askedAt!.getTime())).size <
        MAX_ASKS_PER_PERSON_PER_DAY && !today.some((r) => r.status === 'ASKED')
    );
  }

  /** Their next message would answer that command, not this question. */
  private isMidCommand(
    orgId: string,
    identity: StaffChannelIdentity,
    now: Date,
  ): Promise<boolean> {
    return this.conversations.existsBy({
      organizationId: orgId,
      provider: identity.provider,
      senderIdentifier: identity.identifier,
      status: In(['COLLECTING', 'AWAITING_CONFIRM']),
      expiresAt: MoreThan(now),
    });
  }

  /** Sends each person the same message, on the first chat that takes it. */
  private async tell(
    orgId: string,
    channels: FollowUpChannel[],
    userIds: string[],
    body: string,
    blanks: [string, string],
  ): Promise<void> {
    if (!userIds.length || !channels.length) return;
    const identities = await this.identities.find({
      where: {
        organizationId: orgId,
        userId: In(userIds),
        provider: In(channels.map((c) => c.provider)),
      },
      order: { createdAt: 'ASC' },
    });
    for (const id of userIds) {
      for (const channel of channels) {
        const identity = identities.find(
          (i) => i.userId === id && i.provider === channel.provider,
        );
        if (
          identity &&
          (await this.send(orgId, channel, identity, body, blanks))
        ) {
          break;
        }
      }
    }
  }

  private async send(
    orgId: string,
    channel: FollowUpChannel,
    identity: StaffChannelIdentity,
    body: string,
    /** What fills the WhatsApp template when free text is not allowed. */
    blanks: [string, string],
    buttons?: ReplyButton[][],
  ): Promise<boolean> {
    let template: OutboundPayload['template'];
    if (channel.provider === ChannelProviderType.WHATSAPP_META) {
      const last = await lastWhatsAppMessageFrom(
        this.messages,
        orgId,
        identity.identifier,
      );
      if (!insideWhatsAppWindow(last)) {
        if (!channel.template) {
          this.logger.warn(
            `No WhatsApp job template in org ${orgId}; user ${identity.userId} last wrote over 24 hours ago`,
          );
          return false;
        }
        template = {
          ...channel.template,
          // A template blank cannot hold a line break.
          parameters: blanks.map((p) => p.replace(/\s+/g, ' ')),
        };
      }
    }
    try {
      await this.moduleRef
        .get<ChannelsService>(CHANNEL_SENDER, { strict: false })
        .sendMessage(orgId, 'system:job-follow-up', {
          provider: identity.provider,
          recipient: identity.identifier,
          body: template ? blanks.join('\n') : body,
          ...(template ? { template } : buttons ? { buttons } : {}),
        });
      return true;
    } catch (err) {
      this.logger.warn(
        `Could not message user ${identity.userId} on ${identity.provider}: ${errorText(err)}`,
      );
      return false;
    }
  }

  /**
   * A tap on one of the answers under a question. Null when the button is not
   * one of ours. Tapping again changes the answer until details are given.
   */
  async takeTap(
    orgId: string,
    userId: string,
    provider: ChannelProviderType,
    buttonId: string,
  ): Promise<string | null> {
    const [, id, code] = TAP_ID.exec(buttonId) ?? [];
    if (!id) return null;
    const tap = TAPS[code];
    const row = await this.followUps.findOne({
      where: { id, tenantId: orgId, userId, provider },
    });
    const changing =
      row?.status === 'ANSWERED' &&
      TAP_LABELS.includes(row.reply ?? '') &&
      row.answeredAt!.getTime() > Date.now() - 24 * HOUR_MS;
    if (!row || (row.status !== 'ASKED' && !changing)) {
      return 'That question is closed. You can still write to me about the job.';
    }
    const job = await this.production.get(orgId, row.workOrderId, false);
    if (row.reply !== tap.label) {
      const saved = await this.followUps.update(
        {
          id: row.id,
          tenantId: orgId,
          status: row.status,
          reply: row.reply ?? IsNull(),
        },
        {
          status: 'ANSWERED',
          reply: tap.label,
          answeredAt: new Date(),
          health: tap.health,
          summary: tap.said,
          model: null,
        },
      );
      // The bell now; chats once the reason is in, or when none comes.
      if (saved.affected && tap.health !== 'ON_TRACK') {
        await this.ringBell(
          orgId,
          job,
          `is ${tap.label.toLowerCase()}`,
          tap.said,
          userId,
        );
      }
    }
    const noted = `Noted: ${job.woNumber} is ${tap.label.toLowerCase()}.`;
    return tap.health === 'ON_TRACK'
      ? noted
      : `${noted} What is the reason, and when do you expect it to be ready?`;
  }

  /**
   * Reads a staff message as the answer to what they were last asked, which
   * may be several jobs, or as the reason behind a "Delayed" or "Blocked" they
   * just tapped. Null when nothing is waiting, or it is about something else.
   */
  async readReply(
    orgId: string,
    userId: string,
    provider: ChannelProviderType,
    message: string,
  ): Promise<FollowUpReply | null> {
    if (!message) return null;
    const mine = { tenantId: orgId, userId, provider };
    const rows = await this.followUps.find({
      where: [
        { ...mine, status: 'ASKED' },
        {
          ...mine,
          status: 'ANSWERED',
          reply: In([TAPS.late.label, TAPS.stuck.label]),
          answeredAt: MoreThan(new Date(Date.now() - DETAILS_MS)),
        },
      ],
      order: { askedAt: 'ASC', askAt: 'ASC' },
    });
    if (!rows.length) return null;
    const asked: Asked[] = await Promise.all(
      rows.map(async (row) => ({
        row,
        job: await this.production.get(orgId, row.workOrderId, false),
      })),
    );
    const { options, check } = replyRequest(
      asked.map(({ row, job }) => ({
        woNumber: job.woNumber,
        description: job.description,
        qty: job.qty,
        due: job.dueDate ? documentDay(job.dueDate) : null,
        step: currentOperation(job)?.label ?? null,
        stepRunning: currentOperation(job)?.status === 'RUNNING',
        stepsLeft: job.operations
          .filter((op) => op.status !== 'DONE' && op.status !== 'SKIPPED')
          .map((op) => op.label),
        question: row.question,
        alreadySaid: row.reply,
      })),
      message,
      new Date(),
    );
    let read: ReadReply[];
    let model: string;
    try {
      ({ data: read, model } = await generateChecked(
        this.ai,
        JOB_REPLY_FEATURE,
        options,
        { organizationId: orgId, userId },
        check,
      ));
    } catch (err) {
      this.logger.warn(`Could not read a job reply: ${errorText(err)}`);
      return this.keepUnread(orgId, asked, message, userId);
    }

    const answers: FollowUpAnswer[] = [];
    const waiting: string[] = [];
    for (const { row, job } of asked) {
      const said = read.find((j) => j.job === job.woNumber);
      if (!said) {
        if (row.status === 'ASKED') waiting.push(job.woNumber);
        continue;
      }
      // Details after a tap often leave out what the tap already said.
      const health =
        said.health === 'UNKNOWN' ? (row.health ?? 'UNKNOWN') : said.health;
      const saved = await this.followUps.update(
        {
          id: row.id,
          tenantId: orgId,
          status: row.status,
          reply: row.reply ?? IsNull(),
        },
        {
          status: 'ANSWERED',
          reply: message,
          answeredAt: new Date(),
          health,
          progressPct: said.progressPct,
          summary: said.summary,
          expectedFinish: said.expectedFinish,
          model,
        },
      );
      if (!saved.affected) continue;
      await this.reportProblem(orgId, job, health, said.summary, userId);
      answers.push({
        ...said,
        health,
        woNumber: job.woNumber,
        operationLabel: currentOperation(job)?.label ?? null,
      });
    }
    return answers.length ? { answers, waiting } : null;
  }

  /**
   * The AI is down or could not make sense of the message. What the person
   * wrote is kept word for word and managers are told, so it is never lost.
   */
  private async keepUnread(
    orgId: string,
    asked: Asked[],
    message: string,
    userId: string,
  ): Promise<FollowUpReply | null> {
    const kept: string[] = [];
    const summary = `Not read by the AI. They wrote: "${message.slice(0, 400)}"`;
    for (const { row, job } of asked) {
      const saved = await this.followUps.update(
        { id: row.id, tenantId: orgId, status: 'ASKED' },
        {
          status: 'ANSWERED',
          reply: message,
          answeredAt: new Date(),
          health: 'UNKNOWN',
          summary,
        },
      );
      if (!saved.affected) continue;
      kept.push(job.woNumber);
      await this.ringBell(orgId, job, 'has an unread reply', summary, userId);
    }
    return kept.length ? { answers: [], waiting: [], unread: kept } : null;
  }

  /** "Delayed" or "Blocked" was tapped and no reason followed. */
  private async reportSilentTaps(
    orgId: string,
    jobs: WorkOrderDto[],
    now: Date,
  ): Promise<void> {
    for (const tap of [TAPS.late, TAPS.stuck]) {
      const rows = await this.followUps.find({
        where: {
          tenantId: orgId,
          status: 'ANSWERED',
          reply: tap.label,
          summary: tap.said,
          answeredAt: LessThan(new Date(now.getTime() - REASON_WAIT_MS)),
        },
      });
      for (const row of rows) {
        // Claimed by the words themselves, so it is told once.
        const summary = `${tap.label}. No reason was given.`;
        const claim = await this.followUps.update(
          { id: row.id, tenantId: orgId, summary: tap.said },
          { summary },
        );
        const job = jobs.find((j) => j.id === row.workOrderId);
        if (claim.affected && job) {
          await this.reportProblem(orgId, job, tap.health, summary, row.userId);
        }
      }
    }
  }

  /** A job that was already late is not announced in chat each time someone says so. */
  private async reportProblem(
    orgId: string,
    job: WorkOrderDto,
    health: JobHealth,
    summary: string,
    reporterId: string | null,
  ): Promise<void> {
    if (health === 'BLOCKED') {
      await this.tellManagers(orgId, job, 'blocked', summary, reporterId);
    }
    if (health !== 'AT_RISK') return;
    const [, before] = await this.followUps.find({
      where: { tenantId: orgId, workOrderId: job.id, status: 'ANSWERED' },
      order: { askedAt: 'DESC' },
      take: 2,
    });
    await this.tellManagers(
      orgId,
      job,
      'at risk',
      summary,
      reporterId,
      before?.health !== 'AT_RISK',
    );
  }

  /**
   * The bell, and managers' chats at once. Someone in their quiet hours gets
   * the bell only.
   */
  private async tellManagers(
    orgId: string,
    job: WorkOrderDto,
    state: 'blocked' | 'at risk' | 'likely to be late',
    summary: string,
    reporterId: string | null,
    chat = true,
  ): Promise<void> {
    await this.ringBell(orgId, job, `is ${state}`, summary, reporterId);
    if (!chat) return;
    try {
      const { manager } = this.followUps;
      const now = new Date();
      const awake: string[] = [];
      for (const id of await approvalRecipients(
        manager,
        orgId,
        [PERMISSIONS.WORK_ORDER_UPDATE],
        reporterId ?? undefined,
      )) {
        const prefs = await notificationPreferencesOf(manager, orgId, id);
        if (!quietUntil(prefs, now)) awake.push(id);
      }
      const web = this.config.get('publicWebUrl', { infer: true });
      await this.tell(
        orgId,
        await this.channelsOf(orgId),
        awake,
        `${aboutJob(job)} is ${state}.\n${summary}\n${web}/production/${job.id}`,
        [aboutJob(job), `This job is ${state}: ${summary}`],
      );
    } catch (err) {
      // What happened is saved and the bell has rung; a chat failure stops there.
      this.logger.warn(
        `Could not alert managers about ${job.woNumber}: ${errorText(err)}`,
      );
    }
  }

  private ringBell(
    orgId: string,
    job: WorkOrderDto,
    what: string,
    body: string,
    reporterId: string | null,
  ) {
    return this.notifications.notifyHolders(
      orgId,
      PERMISSIONS.WORK_ORDER_UPDATE,
      {
        type: 'JOB_PROGRESS',
        title: `${job.woNumber} ${what}`,
        body,
        link: `/production/${job.id}`,
        entityType: 'WORK_ORDER',
        entityId: job.id,
      },
      { ...(reporterId ? { excludeUserId: reporterId } : {}), refresh: true },
    );
  }

  // ---- The Follow-ups page ----

  async list(orgId: string): Promise<JobFollowUpsDto> {
    const now = new Date();
    const jobs = await this.production.list(
      orgId,
      {} as WorkOrderQueryPayload,
      false,
    );
    const active = jobs.filter(isActive);
    const { byJob } = await this.forecasts(
      orgId,
      active,
      await this.workWeek(orgId),
      now,
    );
    const open = (await this.openRows(orgId)).filter((r) =>
      active.some((j) => j.id === r.workOrderId),
    );
    const recent = await this.followUps.find({
      where: {
        tenantId: orgId,
        status: In(['ANSWERED', 'NO_REPLY']),
        askedAt: MoreThan(new Date(now.getTime() - 7 * 24 * HOUR_MS)),
      },
      order: { askedAt: 'DESC' },
      take: 50,
    });
    const names = await this.namesOf(orgId, [...open, ...recent]);
    const toDtos = (rows: JobFollowUp[]) =>
      rows.flatMap((row) => {
        const job = jobs.find((j) => j.id === row.workOrderId);
        return job ? [toDto(row, job, names, byJob.get(job.id))] : [];
      });
    return {
      enabled: (await this.channelsOf(orgId)).length > 0,
      open: toDtos(open),
      recent: toDtos(recent),
    };
  }

  async edit(
    orgId: string,
    id: string,
    { question, askAt }: EditJobFollowUpPayload,
  ): Promise<JobFollowUpDto> {
    const row = await this.plannedRow(orgId, id);
    return this.change(row, { question, askAt, edited: true });
  }

  /** Does not ask this one. The AI looks at the job again in a working day. */
  async skip(
    orgId: string,
    id: string,
    byUserId: string,
  ): Promise<JobFollowUpDto> {
    const row = await this.plannedRow(orgId, id);
    const week = await this.workWeek(orgId);
    const by = (await this.namesOf(orgId, [{ userId: byUserId }])).get(
      byUserId,
    );
    return this.change(row, {
      question: null,
      reason: `${by ?? 'Someone'} skipped the planned question.`,
      askAt: nextWorkingTime(week, oneWorkingDayLater(week, new Date())),
      edited: false,
    });
  }

  async askNow(orgId: string, id: string): Promise<JobFollowUpDto> {
    const row = await this.plannedRow(orgId, id);
    const channels = await this.channelsOf(orgId);
    if (!channels.length) {
      throw new ConflictException(
        'Job follow-ups are switched off for every chat. Turn them on in Settings, Channels.',
      );
    }
    const job = await this.production.get(orgId, row.workOrderId, false);
    if (!isActive(job)) {
      throw new ConflictException('This job is no longer in production.');
    }
    row.question ??= DEFAULT_QUESTION;
    await this.followUps.update(
      { id: row.id, tenantId: orgId, status: 'PLANNED' },
      { question: row.question, edited: true },
    );
    const now = new Date();
    const sent = await this.deliver(
      orgId,
      channels,
      [{ row, job }],
      [],
      now,
      true,
    );
    if (!sent.has(row.id)) {
      throw new ConflictException(
        'Nobody could be asked. Check that someone at work today has linked their chat.',
      );
    }
    return this.one(orgId, row.id);
  }

  private async plannedRow(orgId: string, id: string): Promise<JobFollowUp> {
    const row = await this.followUps.findOne({
      where: { id, tenantId: orgId },
    });
    if (!row) throw new NotFoundException('Follow-up not found');
    if (row.status !== 'PLANNED') throw new ConflictException(ALREADY_ASKED);
    return row;
  }

  private async change(
    row: JobFollowUp,
    values: Partial<
      Pick<JobFollowUp, 'question' | 'askAt' | 'edited' | 'reason'>
    >,
  ): Promise<JobFollowUpDto> {
    const saved = await this.followUps.update(
      { id: row.id, tenantId: row.tenantId, status: 'PLANNED' },
      values,
    );
    if (!saved.affected) throw new ConflictException(ALREADY_ASKED);
    return this.one(row.tenantId, row.id);
  }

  private async one(orgId: string, id: string): Promise<JobFollowUpDto> {
    const row = await this.followUps.findOneOrFail({
      where: { id, tenantId: orgId },
    });
    return toDto(
      row,
      await this.production.get(orgId, row.workOrderId, false),
      await this.namesOf(orgId, [row]),
    );
  }

  private async namesOf(
    orgId: string,
    rows: Array<{ userId: string | null }>,
  ): Promise<Map<string, string>> {
    const users: Array<{ id: string; name: string }> =
      await this.followUps.query(
        `SELECT "id", trim("firstName" || ' ' || "lastName") AS "name" FROM "users"
          WHERE "tenant_id" = $1 AND "id" = ANY($2::uuid[])`,
        [orgId, rows.map((r) => r.userId).filter(Boolean)],
      );
    return new Map(users.map((u) => [u.id, u.name]));
  }

  private async channelsOf(orgId: string): Promise<FollowUpChannel[]> {
    return this.enabledChannels(
      await this.configs.find({
        where: {
          organizationId: orgId,
          isEnabled: true,
          provider: In(FOLLOW_UP_PROVIDERS),
        },
      }),
    );
  }

  /** Every active job with what staff last said, those needing attention first. */
  async progressReport(orgId: string): Promise<string> {
    const jobs = (
      await this.production.list(orgId, {} as WorkOrderQueryPayload, false)
    ).filter(isActive);
    if (!jobs.length) return 'No jobs are in production.';
    const { byJob } = await this.forecasts(
      orgId,
      jobs,
      await this.workWeek(orgId),
      new Date(),
    );
    return (await this.buildReport(orgId, jobs, byJob)).text;
  }

  private async buildReport(
    orgId: string,
    jobs: WorkOrderDto[],
    forecasts: Map<string, JobForecast>,
  ): Promise<{ headline: string; text: string }> {
    const rows = await this.followUps.find({
      where: { tenantId: orgId, workOrderId: In(jobs.map((j) => j.id)) },
      order: { createdAt: 'DESC' },
      take: 2000,
    });

    const midnight = new Date();
    midnight.setUTCHours(0, 0, 0, 0);
    const entries = jobs.map((job) => {
      const own = rows.filter((r) => r.workOrderId === job.id);
      const closed = own.find(
        (r) => r.status === 'ANSWERED' || r.status === 'NO_REPLY',
      );
      const answer = own.find((r) => r.status === 'ANSWERED');
      const overdue = !!job.dueDate && new Date(job.dueDate) < midnight;
      const rank = RANK[answer?.health ?? 'UNKNOWN'];
      const forecast = forecasts.get(job.id);
      const late = forecast?.late ? forecast : null;
      return {
        job,
        own,
        closed,
        answer,
        overdue,
        late,
        rank: overdue || late ? Math.min(rank, 1) : rank,
      };
    });
    entries.sort((a, b) => a.rank - b.rank);

    const lines = entries.map(({ job, own, closed, answer, overdue, late }) => {
      const done = job.operations.filter((op) => op.status === 'DONE').length;
      const parts = [
        `${job.woNumber} (${job.description}): ${LABEL[answer?.health ?? 'UNKNOWN']}`,
        `${done}/${job.operations.length} steps done` +
          (answer?.progressPct != null
            ? `, staff say ${answer.progressPct}%`
            : '') +
          (job.dueDate
            ? `, ${overdue ? 'overdue since' : 'due'} ${formatDisplayDate(job.dueDate)}`
            : ''),
      ];
      if (answer) {
        parts.push(
          `${answer.summary} (${formatDisplayDate(answer.answeredAt!.toISOString())})` +
            (answer.expectedFinish
              ? ` Expected finish ${formatDisplayDate(answer.expectedFinish)}.`
              : ''),
        );
      }
      // Staff who named the day are already quoted above.
      if (late && !late.saidByStaff) {
        parts.push(
          `Likely late: the work left runs to about ${formatDisplayDate(late.finish)}.`,
        );
      }
      if (own[0]?.status === 'ASKED') parts.push('Waiting for a reply.');
      else if (closed?.status === 'NO_REPLY') {
        parts.push('No reply to the last question.');
      }
      return parts.join('\n  ');
    });
    let shown = 0;
    let length = 0;
    while (shown < lines.length) {
      length += lines[shown].length + 2;
      if (length > MAX_REPORT_CHARS) break;
      shown++;
    }
    const more = lines.length - shown;

    const count = (health: JobHealth) =>
      entries.filter((e) => e.answer?.health === health).length;
    const headline = [
      `${jobs.length} active ${jobs.length === 1 ? 'job' : 'jobs'}`,
      ...[
        [count('BLOCKED'), 'blocked'] as const,
        [count('AT_RISK'), 'at risk'] as const,
        [entries.filter((e) => e.overdue).length, 'overdue'] as const,
        // A job staff already called late or blocked is counted there.
        [
          entries.filter((e) => e.late && !RISKY.has(e.answer?.health)).length,
          'likely late',
        ] as const,
      ]
        .filter(([n]) => n > 0)
        .map(([n, label]) => `${n} ${label}`),
    ].join(', ');
    return {
      headline,
      text:
        `Progress report: ${headline}\n\n` +
        lines.slice(0, shown).join('\n\n') +
        (more > 0 ? `\n\n…and ${more} more on the Production board.` : ''),
    };
  }

  private enabledChannels(configs: ChannelConfig[]): FollowUpChannel[] {
    const channels: FollowUpChannel[] = [];
    for (const provider of FOLLOW_UP_PROVIDERS) {
      const config = configs.find((c) => c.provider === provider);
      if (!config?.encryptedCredentials) continue;
      const settings = this.crypto.decrypt(config.encryptedCredentials);
      if (settings.staffCheckIns !== true) continue;
      const name = String(settings.checkInTemplateName ?? '').trim();
      const language =
        String(settings.checkInTemplateLanguage ?? '').trim() || 'en';
      channels.push({
        provider,
        ...(provider === ChannelProviderType.WHATSAPP_META && name
          ? { template: { name, language } }
          : {}),
      });
    }
    return channels;
  }

  private openRows(orgId: string): Promise<JobFollowUp[]> {
    return this.followUps.find({
      where: { tenantId: orgId, status: In(['PLANNED', 'ASKED']) },
      order: { askAt: 'ASC' },
    });
  }

  private async close(
    row: JobFollowUp,
    status: 'SKIPPED' | 'NO_REPLY',
  ): Promise<void> {
    // Only from the state it was read in: a reply may have just arrived.
    await this.followUps.update(
      { id: row.id, tenantId: row.tenantId, status: row.status },
      { status },
    );
  }
}

const RANK: Record<JobHealth, number> = {
  BLOCKED: 0,
  AT_RISK: 1,
  UNKNOWN: 2,
  ON_TRACK: 3,
  DONE: 4,
};
const RISKY = new Set<JobHealth | null | undefined>(['BLOCKED', 'AT_RISK']);
const LABEL: Record<JobHealth, string> = {
  BLOCKED: 'BLOCKED',
  AT_RISK: 'AT RISK',
  UNKNOWN: 'no update yet',
  ON_TRACK: 'on track',
  DONE: 'staff say finished',
};
