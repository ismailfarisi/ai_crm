import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { TenantContextService } from '../src/common/context/tenant-context.service';
import type { AppConfig } from '../src/config/configuration';
import { AiService } from '../src/modules/ai/ai.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { ChannelProviderType } from '../src/modules/channels/entities/channel-config.entity';
import { TelegramDriver } from '../src/modules/channels/drivers/telegram.driver';
import { MetaWhatsAppDriver } from '../src/modules/channels/drivers/meta-whatsapp.driver';
import { ChannelCommandService } from '../src/modules/channels/services/channel-command.service';
import { ChannelCryptoService } from '../src/modules/channels/services/channel-crypto.service';
import { ReencryptCredentialsService } from '../src/modules/channels/services/reencrypt-credentials.service';
import { ProductionService } from '../src/modules/production/production.service';
import { JobFollowUpService } from '../src/modules/channels/services/job-follow-up.service';

/** Runs against Postgres with row-level security on, as a cron does: no request, no tenant. */
describe('Job follow-ups', () => {
  let app: INestApplication<App>;
  let db: DataSource;
  let context: TenantContextService;
  let service: JobFollowUpService;
  const HOUR = 3_600_000;
  // Inside working hours, today or tomorrow, so every step below is too.
  const start = new Date();
  start.setUTCDate(start.getUTCDate() + 1);
  start.setUTCHours(6, 0, 0, 0);
  const at = (hours: number) => new Date(start.getTime() + hours * HOUR);

  const ai = jest.fn();
  const telegram = jest.spyOn(TelegramDriver.prototype, 'sendMessage');
  const whatsapp = jest.spyOn(MetaWhatsAppDriver.prototype, 'sendMessage');

  const sql = <T = Record<string, any>>(q: string, args: unknown[] = []) =>
    context.runAsSystem(() => db.query<T[]>(q, args));

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix(
      app.get(ConfigService<AppConfig, true>).get('apiPrefix', { infer: true }),
    );
    await app.init();
    db = app.get(DataSource);
    context = app.get(TenantContextService);
    service = app.get(JobFollowUpService);
    jest.spyOn(app.get(AiService), 'isConfigured').mockResolvedValue(true);
    jest.spyOn(app.get(AiService), 'generateStructured').mockImplementation(
      async (feature, options) =>
        ({
          data: await ai(feature, String(options.messages[0].content)),
          model: 'fake',
          usage: { inputTokens: 0, outputTokens: 0 },
        }) as never,
    );
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  }, 30_000);

  beforeEach(async () => {
    ai.mockReset();
    telegram.mockReset().mockResolvedValue({ externalId: '1' });
    whatsapp.mockReset().mockResolvedValue({ externalId: '1' });
    await sql('DELETE FROM channel_configs');
  });

  /** The tests below run on whatever day tomorrow is. */
  const everyDay = {
    days: [0, 1, 2, 3, 4, 5, 6],
    start: '08:00',
    end: '19:00',
    holidays: [] as string[],
  };
  const setWeek = (org: string, week: object) =>
    sql('UPDATE organizations SET work_week = $2 WHERE id = $1', [org, week]);

  async function shop(
    provider: ChannelProviderType,
    settings: Record<string, unknown>,
  ) {
    const email = `floor${randomUUID()}@example.com`;
    // Not over HTTP: this suite signs up more often than the rate limit allows.
    await context.runAsSystem(() =>
      app.get(AuthService).register(
        {
          organizationName: 'Follow-up QA',
          firstName: 'Sam',
          lastName: 'Floor',
          email,
          password: 'Password123!',
        },
        {},
      ),
    );
    const [user] = await sql(
      'SELECT id, tenant_id FROM users WHERE email = $1',
      [email],
    );
    const org = user.tenant_id as string;
    await setWeek(org, everyDay);
    const identifier = '97150' + String(Date.now()).slice(-7);
    await sql(
      `INSERT INTO channel_configs("organizationId", provider, "isEnabled", "encryptedCredentials") VALUES ($1,$2,true,$3)`,
      [org, provider, app.get(ChannelCryptoService).encrypt(settings)],
    );
    await sql(
      `INSERT INTO staff_channel_identities("organizationId","userId",provider,identifier) VALUES ($1,$2,$3,$4)`,
      [org, user.id, provider, identifier],
    );
    const [job] = await sql(
      `INSERT INTO work_orders(tenant_id, wo_number, status, description, qty, due_date)
       VALUES ($1,'WO-2026-0001','IN_PROGRESS','Gift boxes',500,$2) RETURNING id`,
      [org, at(48)],
    );
    return {
      org,
      userId: user.id as string,
      identifier,
      jobId: job.id as string,
    };
  }

  const plan = (over: Record<string, unknown> = {}) => ({
    plans: [
      {
        job: 'WO-2026-0001',
        ask: true,
        hoursFromNow: 3,
        question: 'Has the die cutting finished?',
        reason: 'It should be done by then.',
        ...over,
      },
    ],
  });
  /** What the AI reads in a reply, one entry per job. */
  const said = (...jobs: Array<Record<string, unknown>>) => ({
    inEnglish: 'It is finished.',
    answersQuestion: true,
    jobs: jobs.map((job) => ({
      job: 'WO-2026-0001',
      quote: '',
      health: 'ON_TRACK',
      progressPct: null,
      finishDay: null,
      summary: 'Fine.',
      alreadyHappened: 'NOTHING',
      ...job,
    })),
  });
  const rows = (org: string) =>
    sql(
      'SELECT * FROM job_follow_ups WHERE tenant_id = $1 ORDER BY created_at',
      [org],
    );

  it('asks when the AI planned to, reads the reply, plans again and reports', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, {
      botToken: 't',
      staffCheckIns: true,
    });
    ai.mockResolvedValue(plan());

    await service.sweep(at(0));
    await service.sweep(at(1));
    // Planned once, and nobody is asked before the chosen time.
    expect(ai).toHaveBeenCalledTimes(1);
    expect(telegram).not.toHaveBeenCalled();

    await service.sweep(at(3));
    await service.sweep(at(4));
    expect(telegram).toHaveBeenCalledTimes(1);
    expect(telegram.mock.calls[0][1]).toMatchObject({
      recipient: s.identifier,
      body: 'WO-2026-0001 (Gift boxes)\nHas the die cutting finished?',
    });

    const say = (message: string) =>
      context.runWithTenant(s.org, () =>
        app
          .get(ChannelCommandService)
          .handleInboundMessage(
            s.org,
            ChannelProviderType.TELEGRAM,
            s.identifier,
            message,
          ),
      );
    ai.mockImplementation((feature: string) =>
      feature === 'production.follow_up_reply'
        ? said({
            health: 'BLOCKED',
            progressPct: 40,
            finishDay: 'soon',
            summary: 'The die is broken and a new one comes tomorrow.',
          })
        : plan({ hoursFromNow: 20 }),
    );
    const reply = await say('die is broken, new one tomorrow');
    expect(reply.reply?.body).toBe(
      'Noted for WO-2026-0001: The die is broken and a new one comes tomorrow.',
    );
    const [answered] = await rows(s.org);
    expect(answered).toMatchObject({
      status: 'ANSWERED',
      health: 'BLOCKED',
      progress_pct: 40,
      expected_finish: null,
    });

    await service.sweep(at(5));
    expect((await rows(s.org)).map((r) => r.status)).toEqual([
      'ANSWERED',
      'PLANNED',
    ]);
    expect(ai.mock.calls.at(-1)![1]).toContain('The die is broken');

    const report = await context.runWithTenant(s.org, () =>
      service.progressReport(s.org),
    );
    expect(report).toContain('WO-2026-0001 (Gift boxes): BLOCKED');
    expect(report).toContain('staff say 40%');
  }, 30_000);

  it('leaves a message about something else to the ordinary commands', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, {
      botToken: 't',
      staffCheckIns: true,
    });
    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    ai.mockResolvedValue({ inEnglish: 'x', answersQuestion: false, jobs: [] });
    const answer = await context.runWithTenant(s.org, () =>
      service.readReply(
        s.org,
        s.userId,
        ChannelProviderType.TELEGRAM,
        'create a quote',
      ),
    );
    expect(answer).toBeNull();
    expect((await rows(s.org))[0].status).toBe('ASKED');
  }, 30_000);

  it('asks for confirmation before a reply changes the board', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, {
      botToken: 't',
      staffCheckIns: true,
    });
    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    ai.mockResolvedValue(
      said({
        health: 'DONE',
        progressPct: 100,
        summary: 'The job is finished.',
        alreadyHappened: 'JOB_COMPLETE',
      }),
    );
    const result = await context.runWithTenant(s.org, () =>
      app
        .get(ChannelCommandService)
        .handleInboundMessage(
          s.org,
          ChannelProviderType.TELEGRAM,
          s.identifier,
          'yes, all done',
        ),
    );
    expect(result.reply?.body).toContain('How many good pieces');
    const [job] = await sql('SELECT status FROM work_orders WHERE id = $1', [
      s.jobId,
    ]);
    expect(job.status).toBe('IN_PROGRESS');
  }, 30_000);

  it('drops a planned question once the board has changed, and plans again', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, {
      botToken: 't',
      staffCheckIns: true,
    });
    ai.mockResolvedValue(plan());
    await service.sweep(at(0));
    await sql('UPDATE work_orders SET due_date = $2 WHERE id = $1', [
      s.jobId,
      at(72),
    ]);
    await service.sweep(at(3));
    expect(telegram).not.toHaveBeenCalled();
    expect((await rows(s.org)).map((r) => r.status)).toEqual([
      'SKIPPED',
      'PLANNED',
    ]);
    await sql(`UPDATE work_orders SET status = 'COMPLETE' WHERE id = $1`, [
      s.jobId,
    ]);
    await service.sweep(at(6));
    expect(telegram).not.toHaveBeenCalled();
    expect((await rows(s.org))[1].status).toBe('SKIPPED');
  }, 30_000);

  it('never asks outside working hours, and records a silence after a day', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, {
      botToken: 't',
      staffCheckIns: true,
    });
    ai.mockResolvedValue(plan({ hoursFromNow: 14 })); // 20:00 UTC
    await service.sweep(at(0));
    await service.sweep(at(14));
    expect(telegram).not.toHaveBeenCalled();
    expect((await rows(s.org))[0].ask_at).toEqual(at(22)); // 04:00 UTC
    await service.sweep(at(22));
    expect(telegram).toHaveBeenCalledTimes(1);
    await service.sweep(at(47));
    expect((await rows(s.org)).map((r) => r.status)).toEqual([
      'NO_REPLY',
      'PLANNED',
    ]);
  }, 30_000);

  it('sends the owner one report a night, even when the AI is down', async () => {
    await shop(ChannelProviderType.TELEGRAM, {
      botToken: 't',
      staffCheckIns: true,
    });
    ai.mockRejectedValue(new Error('down'));
    await service.sweep(at(9)); // 19:00 in Dubai
    expect(telegram).not.toHaveBeenCalled();
    await service.sweep(at(10));
    await service.sweep(at(11));
    expect(telegram).toHaveBeenCalledTimes(1);
    expect(telegram.mock.calls[0][1].body).toContain(
      'Progress report: 1 active job\n\nWO-2026-0001 (Gift boxes)',
    );
    await service.sweep(at(34));
    expect(telegram).toHaveBeenCalledTimes(2);
  }, 30_000);

  it('sends the report headline in the WhatsApp template outside the 24 hours', async () => {
    await shop(ChannelProviderType.WHATSAPP_META, {
      phoneNumberId: 'p',
      accessToken: 'a',
      staffCheckIns: true,
      checkInTemplateName: 'job_question',
    });
    ai.mockResolvedValue(plan());
    await service.sweep(at(10));
    expect(whatsapp).toHaveBeenCalledTimes(1);
    expect(whatsapp.mock.calls[0][1].template?.parameters).toEqual([
      'Daily progress report',
      '1 active job. Reply "progress report" for the details.',
    ]);
  }, 30_000);

  it('uses the WhatsApp template when the person has not written for a day', async () => {
    const s = await shop(ChannelProviderType.WHATSAPP_META, {
      phoneNumberId: 'p',
      accessToken: 'a',
      staffCheckIns: true,
      checkInTemplateName: 'job_question',
    });
    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    expect(whatsapp.mock.calls[0][1].template).toEqual({
      name: 'job_question',
      language: 'en',
      parameters: [
        'WO-2026-0001 (Gift boxes)',
        'Has the die cutting finished?',
      ],
    });
    expect((await rows(s.org))[0].provider).toBe('WHATSAPP_META');
  }, 30_000);

  it('does nothing on a channel where it is not switched on', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, { botToken: 't' });
    await service.sweep(at(0));
    expect(ai).not.toHaveBeenCalled();
    expect(await rows(s.org)).toEqual([]);
  }, 30_000);

  /** Another person in the organisation, with chat linked. */
  async function colleague(org: string, role: 'manager' | 'member') {
    const id = randomUUID();
    await sql(
      `INSERT INTO users(id, tenant_id, email, "passwordHash", "firstName", "lastName")
       VALUES ($1,$2,$3,'x','Ahmed','Khan')`,
      [id, org, `${id}@example.com`],
    );
    await sql(
      `INSERT INTO user_roles("userId", "roleId")
       SELECT $1, id FROM roles WHERE tenant_id = $2 AND slug = $3`,
      [id, org, role],
    );
    await sql(
      `INSERT INTO staff_channel_identities("organizationId","userId",provider,identifier) VALUES ($1,$2,'TELEGRAM',$3)`,
      [org, id, id],
    );
    return id;
  }
  const askedOn = (call: number) => telegram.mock.calls[call][1].recipient;

  it('asks the person the job was given to, unless they are on leave', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, {
      botToken: 't',
      staffCheckIns: true,
    });
    const worker = await colleague(s.org, 'member');
    const assign = (assigneeId: string) =>
      context.runWithTenant(s.org, () =>
        app
          .get(ProductionService)
          .assign(s.org, s.jobId, { assigneeId }, false),
      );
    expect((await assign(worker)).assignee).toEqual({
      id: worker,
      name: 'Ahmed Khan',
    });
    await expect(assign(randomUUID())).rejects.toThrow('not an active member');

    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    expect(askedOn(0)).toBe(worker);

    await sql(`UPDATE job_follow_ups SET status = 'SKIPPED'`);
    const [employee] = await sql(
      `INSERT INTO employees(tenant_id, employee_number, first_name, last_name, user_id, joining_date, payment_method)
       VALUES ($1,'E1','Ahmed','Khan',$2,'2026-01-01','CASH') RETURNING id`,
      [s.org, worker],
    );
    await sql(
      `INSERT INTO leave_records(tenant_id, employee_id, type, start_date, end_date, days)
       VALUES ($1,$2,'ANNUAL',$3::date,$3::date,1)`,
      [s.org, employee.id, at(3)],
    );
    await service.sweep(at(3));
    expect(telegram).toHaveBeenCalledTimes(2);
    expect(askedOn(1)).toBe(s.identifier);
  }, 30_000);

  it('gives a step to someone else than the job, over the API', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, {
      botToken: 't',
      staffCheckIns: true,
    });
    const [worker, cutter] = [
      await colleague(s.org, 'member'),
      await colleague(s.org, 'member'),
    ];
    const [op] = await sql(
      `INSERT INTO work_order_operations(tenant_id, work_order_id, sequence, label, work_center_id, work_center_name)
       VALUES ($1,$2,1,'Die cutting',$3,'Cutter') RETURNING id`,
      [s.org, s.jobId, randomUUID()],
    );
    const [{ email }] = await sql('SELECT email FROM users WHERE id = $1', [
      s.userId,
    ]);
    const agent = request.agent(app.getHttpServer());
    await agent
      .post('/api/v1/auth/login')
      .send({ email, password: 'Password123!' })
      .expect(200);
    const patch = (body: object) =>
      agent.patch(`/api/v1/work-orders/${s.jobId}/assignee`).send(body);
    await patch({ assigneeId: worker }).expect(200);
    const res = await patch({ assigneeId: cutter, operationId: op.id }).expect(
      200,
    );
    expect(res.body.assignee.id).toBe(worker);
    expect(res.body.operations[0].assignee.id).toBe(cutter);
    const audited = await sql(
      `SELECT action FROM audit_logs WHERE tenant_id = $1 AND action = 'work_order.assignee'`,
      [s.org],
    );
    expect(audited).toHaveLength(2);

    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    expect(askedOn(0)).toBe(cutter);
  }, 30_000);

  it('shares questions between managers when nobody has the job', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, {
      botToken: 't',
      staffCheckIns: true,
    });
    const manager = await colleague(s.org, 'manager');
    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    await sql(`UPDATE job_follow_ups SET status = 'SKIPPED'`);
    await service.sweep(at(3));
    expect([askedOn(0), askedOn(1)].sort()).toEqual(
      [s.identifier, manager].sort(),
    );
  }, 30_000);

  it('asks nobody on a day off, and does not count it as silence', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, {
      botToken: 't',
      staffCheckIns: true,
    });
    const day = (hours: number) => at(hours).toISOString().slice(0, 10);
    const weekday = (hours: number) =>
      at(hours).toLocaleDateString('en-GB', {
        weekday: 'long',
        timeZone: 'UTC',
      });
    await setWeek(s.org, { ...everyDay, holidays: [day(0), day(48)] });
    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    expect(telegram).not.toHaveBeenCalled();
    expect((await rows(s.org))[0].ask_at).toEqual(at(22));
    expect(ai.mock.calls[0][1]).toContain(
      `Days off in the next week: ${weekday(0)} ${day(0)} (today), ${weekday(48)} ${day(48)} (in 2 days).`,
    );

    await service.sweep(at(24));
    expect(telegram).toHaveBeenCalledTimes(1);
    await service.sweep(at(49)); // a day later, but a holiday
    expect((await rows(s.org))[0].status).toBe('ASKED');
    await service.sweep(at(73));
    expect((await rows(s.org))[0].status).toBe('NO_REPLY');
  }, 30_000);

  it('tells managers on chat at once when a job is blocked, but not in quiet hours', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, {
      botToken: 't',
      staffCheckIns: true,
    });
    const manager = await colleague(s.org, 'manager');
    const asleep = await colleague(s.org, 'manager');
    const worker = await colleague(s.org, 'member');
    // Quiet from an hour ago until an hour from now, in UTC.
    const clock = (hours: number) =>
      new Date(Date.now() + hours * HOUR).toISOString().slice(11, 16);
    await sql(
      `INSERT INTO notification_preferences(tenant_id, user_id, approval_channels, outcome_channels, quiet_hours_start, quiet_hours_end, timezone)
       VALUES ($1,$2,'{BELL}','{BELL}',$3,$4,'UTC')`,
      [s.org, asleep, clock(-1), clock(1)],
    );
    await sql('UPDATE work_orders SET assignee_id = $2 WHERE id = $1', [
      s.jobId,
      worker,
    ]);
    const report = async (health: string, hours: number) => {
      ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
      await service.sweep(at(hours));
      telegram.mockClear();
      ai.mockResolvedValue(
        said({ quote: 'x', health, summary: 'The die is broken.' }),
      );
      await context.runWithTenant(s.org, () =>
        service.readReply(s.org, worker, ChannelProviderType.TELEGRAM, 'x'),
      );
      return telegram.mock.calls.map((c) => c[1]);
    };

    const alerts = await report('BLOCKED', 0);
    expect(alerts.map((a) => a.recipient).sort()).toEqual(
      [s.identifier, manager].sort(),
    );
    expect(alerts[0].body).toContain(
      'WO-2026-0001 (Gift boxes) is blocked.\nThe die is broken.\n',
    );
    expect(alerts[0].body).toContain(`/production/${s.jobId}`);
    const bells = await sql(
      `SELECT user_id FROM notifications WHERE tenant_id = $1 AND type = 'JOB_PROGRESS'`,
      [s.org],
    );
    expect(bells).toHaveLength(3);

    // Newly at risk is worth a message; still at risk is not.
    expect(await report('AT_RISK', 3)).toHaveLength(2);
    expect(await report('AT_RISK', 6)).toHaveLength(0);
  }, 30_000);

  const telegramShop = () =>
    shop(ChannelProviderType.TELEGRAM, { botToken: 't', staffCheckIns: true });
  const hear = (
    s: { org: string; identifier: string },
    message: string,
    buttonId?: string,
  ) =>
    context.runWithTenant(s.org, () =>
      app
        .get(ChannelCommandService)
        .handleInboundMessage(
          s.org,
          ChannelProviderType.TELEGRAM,
          s.identifier,
          message,
          undefined,
          { buttonId },
        ),
    );
  /** A step of `estimate` minutes; with `actual`, on a job finished last week. */
  async function step(
    s: { org: string; jobId: string },
    workCenter: string,
    estimate: number,
    actual?: number,
  ) {
    let jobId = s.jobId;
    if (actual) {
      const [job] = await sql(
        `INSERT INTO work_orders(tenant_id, wo_number, status, description, qty, completed_at)
         VALUES ($1,$2,'COMPLETE','Old job',1,$3) RETURNING id`,
        [s.org, `WO-OLD-${randomUUID().slice(0, 8)}`, at(-24 * 7)],
      );
      jobId = job.id;
    }
    await sql(
      `INSERT INTO work_order_operations(tenant_id, work_order_id, sequence, label, work_center_id, work_center_name, status, estimated_run_minutes, actual_minutes)
       VALUES ($1,$2,1,'Die cutting',$3,'Cutter',$4,$5,$6)`,
      [
        s.org,
        jobId,
        workCenter,
        actual ? 'DONE' : 'PENDING',
        estimate,
        actual ?? 0,
      ],
    );
  }

  it('learns how long steps really take, and warns once before a job is late', async () => {
    const s = await telegramShop();
    const cutter = randomUUID();
    // 22 hours of work: two working days by the estimate, four at the usual pace.
    await step(s, cutter, 22 * 60);
    ai.mockResolvedValue(plan());
    await service.sweep(at(0));
    expect(telegram).not.toHaveBeenCalled();
    expect(ai.mock.calls[0][1]).toContain('usually takes about 1320 minutes');

    for (let i = 0; i < 3; i++) await step(s, cutter, 60, 120);
    await sql(`UPDATE job_follow_ups SET status = 'SKIPPED'`);
    await service.sweep(at(1));
    await service.sweep(at(2));
    expect(ai.mock.lastCall![1]).toContain('usually takes about 2640 minutes');
    expect(ai.mock.lastCall![1]).toContain('"likelyLate": true');
    expect(telegram).toHaveBeenCalledTimes(1);
    expect(telegram.mock.calls[0][1].body).toContain(
      'WO-2026-0001 (Gift boxes) is likely to be late.',
    );
    // The report counts from the real clock, a day behind the sweeps above.
    await sql('UPDATE work_orders SET due_date = $2 WHERE id = $1', [
      s.jobId,
      at(0),
    ]);
    const report = await context.runWithTenant(s.org, () =>
      service.progressReport(s.org),
    );
    expect(report).toContain('1 likely late');
    expect(report).toContain('Likely late: the work left runs to about');
  }, 30_000);

  it('asks about several jobs in one message and reads one reply for them', async () => {
    const s = await telegramShop();
    await sql(
      `INSERT INTO work_orders(tenant_id, wo_number, status, description, qty)
       VALUES ($1,'WO-2026-0002','RELEASED','Signs',5), ($1,'WO-2026-0003','RELEASED','Labels',9)`,
      [s.org],
    );
    const [first] = plan().plans;
    ai.mockResolvedValue({
      plans: [
        { ...first, hoursFromNow: 1 },
        { ...first, hoursFromNow: 2, job: 'WO-2026-0002', question: 'Cut?' },
        { ...first, hoursFromNow: 9, job: 'WO-2026-0003', question: 'Ink?' },
      ],
    });
    await service.sweep(at(0));
    await service.sweep(at(1));
    await service.sweep(at(2));
    expect(telegram).toHaveBeenCalledTimes(1);
    const sent = telegram.mock.calls[0][1];
    expect(sent.body).toBe(
      'About 2 jobs. You can answer them all in one message.\n\n1. WO-2026-0001 (Gift boxes): Has the die cutting finished?\n\n2. WO-2026-0002 (Signs): Cut?',
    );
    expect(sent.buttons!.map((r) => r.map((b) => b.label))).toEqual([
      ['1. On track', '1. Delayed', '1. Blocked'],
      ['2. On track', '2. Delayed', '2. Blocked'],
    ]);

    ai.mockResolvedValueOnce(
      said({ quote: 'first one is cut', summary: 'Cutting is done.' }),
    );
    expect((await hear(s, 'first one is cut')).reply?.body).toBe(
      'Noted for WO-2026-0001: Cutting is done.\n\nStill waiting to hear about WO-2026-0002.',
    );
    ai.mockResolvedValueOnce(
      said({
        quote: 'second not yet',
        job: 'WO-2026-0002',
        summary: 'Not yet cut.',
      }),
    );
    expect((await hear(s, 'second not yet')).reply?.body).toBe(
      'Noted for WO-2026-0002: Not yet cut.',
    );
  }, 30_000);

  it('confirms several board changes from one message, one after the other', async () => {
    const s = await telegramShop();
    await sql(
      `INSERT INTO work_orders(tenant_id, wo_number, status, description, qty)
       VALUES ($1,'WO-2026-0002','IN_PROGRESS','Signs',5)`,
      [s.org],
    );
    const [first] = plan().plans;
    ai.mockResolvedValue({
      plans: [
        { ...first, hoursFromNow: 0 },
        { ...first, hoursFromNow: 0, job: 'WO-2026-0002' },
      ],
    });
    await service.sweep(at(0));
    ai.mockResolvedValueOnce(
      said(
        { quote: 'both', alreadyHappened: 'JOB_COMPLETE', health: 'DONE' },
        {
          quote: 'both',
          alreadyHappened: 'JOB_COMPLETE',
          health: 'DONE',
          job: 'WO-2026-0002',
        },
      ),
    );
    // Both were asked at the same moment, so either may come first.
    const asks = (body?: string) =>
      body?.match(/How many good pieces were produced for (\S+)\?/)?.[1];
    const firstJob = asks((await hear(s, 'both all done')).reply?.body);
    const secondJob = ['WO-2026-0001', 'WO-2026-0002'].find(
      (job) => job !== firstJob,
    )!;
    expect(firstJob).toMatch(/^WO-2026-000[12]$/);
    // Turning one down still leads to the other.
    const next = (await hear(s, 'no')).reply?.body;
    expect(next).toContain('Cancelled');
    expect(asks(next)).toBe(secondJob);
    ai.mockResolvedValue({ quantityCompleted: 5 });
    expect((await hear(s, '5')).reply?.body).toBe(
      `Complete ${secondJob} with 5 pieces? Reply YES or NO.`,
    );
    const [job] = await sql(
      `SELECT status FROM work_orders WHERE tenant_id = $1 AND wo_number = $2`,
      [s.org, secondJob],
    );
    expect(job.status).toBe('IN_PROGRESS');
  }, 30_000);

  it('takes a tap without the AI, then reads the reason that follows', async () => {
    const s = await telegramShop();
    const manager = await colleague(s.org, 'manager');
    await sql('UPDATE work_orders SET assignee_id = $2 WHERE id = $1', [
      s.jobId,
      s.userId,
    ]);
    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    const [ok, , stuck] = telegram.mock.calls[0][1].buttons![0];
    telegram.mockClear();
    ai.mockClear();

    expect((await hear(s, ok.label, ok.id)).reply?.body).toBe(
      'Noted: WO-2026-0001 is on track.',
    );
    // Changed their mind; and a second tap on the same button changes nothing.
    await hear(s, stuck.label, stuck.id);
    expect((await hear(s, stuck.label, stuck.id)).reply?.body).toContain(
      'What is the reason',
    );
    expect(ai).not.toHaveBeenCalled();
    // Managers' chats wait a moment for the reason, then are told once.
    expect(telegram).not.toHaveBeenCalled();
    ai.mockResolvedValue(plan({ hoursFromNow: 20 }));
    await service.sweep(at(1));
    await service.sweep(at(1));
    expect(telegram.mock.calls.map((c) => c[1].recipient)).toEqual([manager]);
    expect(telegram.mock.calls[0][1].body).toContain('No reason was given.');

    ai.mockResolvedValue(
      said({
        quote: 'no board in stock',
        health: 'UNKNOWN',
        summary: 'No board.',
      }),
    );
    await hear(s, 'no board in stock');
    expect(ai.mock.lastCall![1]).toContain('"alreadySaid": "Blocked"');
    expect((await rows(s.org))[0]).toMatchObject({
      status: 'ANSWERED',
      health: 'BLOCKED',
      summary: 'No board.',
    });
    // Someone else's button does nothing.
    const other = { ...s, identifier: manager };
    expect((await hear(other, ok.label, ok.id)).reply?.body).toContain(
      'closed',
    );
    // Once the reason is in, so does this one.
    expect((await hear(s, ok.label, ok.id)).reply?.body).toContain('closed');
  }, 30_000);

  it('lets people see, edit, skip and send planned questions', async () => {
    const s = await telegramShop();
    ai.mockResolvedValue(plan());
    await service.sweep(at(0));
    const [{ email }] = await sql('SELECT email FROM users WHERE id = $1', [
      s.userId,
    ]);
    const agent = request.agent(app.getHttpServer());
    await agent
      .post('/api/v1/auth/login')
      .send({ email, password: 'Password123!' })
      .expect(200);
    const url = '/api/v1/job-follow-ups';
    const list = await agent.get(url).expect(200);
    expect(list.body).toMatchObject({
      enabled: true,
      open: [
        { woNumber: 'WO-2026-0001', reason: 'It should be done by then.' },
      ],
      recent: [],
    });
    const { id } = list.body.open[0];

    const day = at(24).toISOString().slice(0, 10);
    const edited = await agent
      .patch(`${url}/${id}`)
      .send({ question: 'Is it packed?', day, time: '10:00' })
      .expect(200);
    expect(edited.body).toMatchObject({
      question: 'Is it packed?',
      askAt: at(24).toISOString(),
      edited: true,
    });
    await agent.patch(`${url}/${id}`).send({ question: '' }).expect(400);
    // A change on the board does not throw away what a person wrote.
    await sql('UPDATE work_orders SET due_date = $2 WHERE id = $1', [
      s.jobId,
      at(72),
    ]);
    await service.sweep(at(1));
    expect(await rows(s.org)).toHaveLength(1);

    const skipped = await agent.post(`${url}/${id}/skip`).expect(200);
    expect(skipped.body).toMatchObject({
      question: null,
      reason: 'Sam Floor skipped the planned question.',
    });

    const sent = await agent.post(`${url}/${id}/ask`).expect(200);
    expect(sent.body).toMatchObject({ status: 'ASKED', person: 'Sam Floor' });
    expect(telegram).toHaveBeenCalledTimes(1);
    await agent.post(`${url}/${id}/ask`).expect(409);
    await agent.post(`${url}/${randomUUID()}/ask`).expect(404);

    const audited = await sql(
      `SELECT action FROM audit_logs WHERE tenant_id = $1 AND subject_type = 'JOB_FOLLOW_UP' ORDER BY created_at`,
      [s.org],
    );
    expect(audited.map((a) => a.action)).toEqual([
      'job_follow_up.update',
      'job_follow_up.skip',
      'job_follow_up.ask',
    ]);

    // Another organisation sees none of it.
    const elsewhere = await telegramShop();
    await context.runWithTenant(elsewhere.org, async () => {
      expect((await service.list(elsewhere.org)).open).toEqual([]);
      await expect(service.askNow(elsewhere.org, id)).rejects.toThrow(
        'not found',
      );
    });
  }, 30_000);

  it('passes the jobs on when the first person cannot be reached', async () => {
    const s = await telegramShop();
    const manager = await colleague(s.org, 'manager');
    await sql('UPDATE work_orders SET assignee_id = $2 WHERE id = $1', [
      s.jobId,
      s.userId,
    ]);
    telegram.mockRejectedValueOnce(new Error('bot was blocked'));
    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    expect([askedOn(0), askedOn(1)]).toEqual([s.identifier, manager]);
    expect((await rows(s.org))[0]).toMatchObject({
      status: 'ASKED',
      user_id: manager,
    });
  }, 30_000);

  it('sends the report on request with the AI down, even with a question open', async () => {
    const s = await telegramShop();
    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    ai.mockReset().mockRejectedValue(new Error('down'));
    expect((await hear(s, 'Progress report')).reply?.body).toContain(
      'Progress report: 1 active job',
    );
    expect(ai).not.toHaveBeenCalled();
    expect((await rows(s.org))[0].status).toBe('ASKED');
  }, 30_000);

  it('keeps what someone wrote when the AI cannot read it', async () => {
    const s = await telegramShop();
    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    ai.mockReset().mockRejectedValue(new Error('down'));
    expect((await hear(s, 'die toot gaya')).reply?.body).toContain(
      'saved your words for the manager with WO-2026-0001',
    );
    expect((await rows(s.org))[0]).toMatchObject({
      status: 'ANSWERED',
      health: 'UNKNOWN',
      reply: 'die toot gaya',
      summary: 'Not read by the AI. They wrote: "die toot gaya"',
    });
  }, 30_000);

  it('tells someone who links their chat only what they can do', async () => {
    const s = await telegramShop();
    const link = async (userId: string) => {
      const { code } = await app
        .get(ChannelCommandService)
        .createLinkCode(s.org, userId);
      return (await hear({ org: s.org, identifier: randomUUID() }, code)).reply
        ?.body;
    };
    const operator = await context.runWithTenant(s.org, async () =>
      link(await colleague(s.org, 'member')),
    );
    expect(operator).toContain('Questions about your jobs may come here');
    expect(operator).not.toContain('approve');
    expect(await context.runWithTenant(s.org, () => link(s.userId))).toContain(
      '"approve <quote number>"',
    );
  }, 30_000);

  it('re-encrypts credentials saved before APP_SECRET was set', async () => {
    const s = await shop(ChannelProviderType.TELEGRAM, { botToken: 'old' });
    const crypto = new ChannelCryptoService(
      'a-private-secret-of-32-characters!!',
    );
    const run = () =>
      new ReencryptCredentialsService(
        db,
        crypto,
        context,
      ).onApplicationBootstrap();
    const saved = async () =>
      (
        await sql(
          `SELECT "encryptedCredentials" AS c FROM channel_configs WHERE "organizationId" = $1`,
          [s.org],
        )
      )[0].c as string;
    const before = await saved();
    const set = process.env.APP_SECRET;
    process.env.APP_SECRET = 'set';
    try {
      await run();
      const after = await saved();
      expect(after).not.toBe(before);
      expect(crypto.decrypt(after)).toEqual({ botToken: 'old' });
      expect(() => app.get(ChannelCryptoService).decrypt(after)).toThrow();
      await run();
      expect(await saved()).toBe(after);
    } finally {
      if (set === undefined) delete process.env.APP_SECRET;
      else process.env.APP_SECRET = set;
    }
  }, 30_000);
});
