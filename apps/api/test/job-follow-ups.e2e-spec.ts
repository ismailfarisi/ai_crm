import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { TenantContextService } from '../src/common/context/tenant-context.service';
import type { AppConfig } from '../src/config/configuration';
import { AiService } from '../src/modules/ai/ai.service';
import { ChannelProviderType } from '../src/modules/channels/entities/channel-config.entity';
import { TelegramDriver } from '../src/modules/channels/drivers/telegram.driver';
import { MetaWhatsAppDriver } from '../src/modules/channels/drivers/meta-whatsapp.driver';
import { ChannelCommandService } from '../src/modules/channels/services/channel-command.service';
import { ChannelCryptoService } from '../src/modules/channels/services/channel-crypto.service';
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

  async function shop(
    provider: ChannelProviderType,
    settings: Record<string, unknown>,
  ) {
    const email = `floor${randomUUID()}@example.com`;
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        organizationName: 'Follow-up QA',
        firstName: 'Sam',
        lastName: 'Floor',
        email,
        password: 'Password123!',
      })
      .expect(201);
    const [user] = await sql(
      'SELECT id, tenant_id FROM users WHERE email = $1',
      [email],
    );
    const org = user.tenant_id as string;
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
});
