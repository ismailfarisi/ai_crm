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
        ? {
            answersQuestion: true,
            health: 'BLOCKED',
            progressPct: 40,
            expectedFinish: 'soon',
            summary: 'The die is broken and a new one comes tomorrow.',
            boardAction: 'NONE',
          }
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
    ai.mockResolvedValue({
      answersQuestion: false,
      health: 'UNKNOWN',
      progressPct: null,
      expectedFinish: null,
      summary: 'x',
      boardAction: 'NONE',
    });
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
    ai.mockResolvedValue({
      answersQuestion: true,
      health: 'DONE',
      progressPct: 100,
      expectedFinish: null,
      summary: 'The job is finished.',
      boardAction: 'COMPLETE',
    });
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
    await setWeek(s.org, { ...everyDay, holidays: [day(0), day(48)] });
    ai.mockResolvedValue(plan({ hoursFromNow: 0 }));
    await service.sweep(at(0));
    expect(telegram).not.toHaveBeenCalled();
    expect((await rows(s.org))[0].ask_at).toEqual(at(22));
    expect(ai.mock.calls[0][1]).toContain(
      `Days off in the next week: ${day(0)}, ${day(48)}.`,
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
      ai.mockResolvedValue({
        answersQuestion: true,
        health,
        progressPct: null,
        expectedFinish: null,
        summary: 'The die is broken.',
        boardAction: 'NONE',
      });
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
