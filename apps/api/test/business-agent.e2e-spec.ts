import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { App } from 'supertest/types';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import type { AppConfig } from '../src/config/configuration';
import { AppModule } from './../src/app.module';
import { AiService } from '../src/modules/ai/ai.service';
import { ChannelsService } from '../src/modules/channels/channels.service';
import { ChannelCommandService } from '../src/modules/channels/services/channel-command.service';
import { ChannelProviderType } from '../src/modules/channels/entities/channel-config.entity';
import { DataSource } from 'typeorm';
import { TenantContextService } from '../src/common/context/tenant-context.service';
import { BusinessScheduler } from '../src/modules/channels/business/scheduler';

describe('Business agent', () => {
  let app: INestApplication<App>;
  const api = '/api/v1';
  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication<NestExpressApplication>();
    const config = app.get(ConfigService<AppConfig, true>);
    app.setGlobalPrefix(config.get('apiPrefix', { infer: true }));
    app.use(cookieParser());
    await app.init();
  }, 60000);
  afterAll(async () => {
    await app?.close();
  }, 30000);

  it('isolates memory, learns a routine and runs an approved briefing', async () => {
    async function signup() {
      const register = await request(app.getHttpServer())
        .post(api + '/auth/register')
        .send({
          organizationName: 'Assistant QA',
          firstName: 'Alex',
          lastName: 'Test',
          email: 'agent' + Date.now() + '@example.com',
          password: 'Password123!',
        })
        .expect(201);
      const set = register.headers['set-cookie'] as unknown as string[];
      return set.find((c) => c.startsWith('crm_access_token='))!.split(';')[0];
    }
    const a = await signup(),
      b = await signup();
    const get = (cookie: string) =>
      request(app.getHttpServer())
        .get(api + '/business-agent')
        .set('Cookie', cookie)
        .expect(200);
    const post = (body: object) =>
      request(app.getHttpServer())
        .post(api + '/business-agent')
        .set('Cookie', a)
        .send(body);
    const db = app.get(DataSource),
      context = app.get(TenantContextService);
    const sql = (q: string, args: unknown[]) =>
      context.runAsSystem(() => db.query(q, args));
    await post({ op: 'ask', message: 'Remember Use short greetings' }).expect(
      201,
    );
    const { memories } = (await get(a)).body;
    expect(memories[0].note).toBe('Use short greetings');
    expect((await get(b)).body.memories).toEqual([]);
    const [owner] = await sql('SELECT * FROM agent_memories WHERE id=$1', [
      memories[0].id,
    ]);
    const [account] = await sql(
      `INSERT INTO email_accounts(tenant_id,"userId","emailAddress","providerType","syncStatus")
      VALUES($1,$2,'test@example.com','GMAIL_OAUTH','ACTIVE') RETURNING id`,
      [owner.tenant_id, owner.user_id],
    );
    const [thread] = await sql(
      `INSERT INTO email_threads(tenant_id,"emailAccountId","providerThreadId",subject,"lastMessageAt","isRead")
      VALUES($1,$2,'tt','Gift boxes',now(),false) RETURNING id`,
      [owner.tenant_id, account.id],
    );
    await sql(
      `INSERT INTO email_messages(tenant_id,"emailAccountId","threadId","providerMessageId",direction,"fromEmail",subject,"bodyText",status,"sentAt")
      VALUES($1,$2,$3,'mm','INBOUND','buyer@example.com','Gift boxes','Please quote 100 boxes','RECEIVED',now())`,
      [owner.tenant_id, account.id, thread.id],
    );
    const channel = app.get(ChannelCommandService);
    const download = jest
      .spyOn(app.get(ChannelsService), 'downloadMedia')
      .mockResolvedValue({
        buffer: Buffer.from('mock'),
        mimeType: 'audio/ogg',
      });
    const voice = jest
      .spyOn(app.get(AiService), 'transcribeVoice')
      .mockResolvedValue('Check Gmail from buyer');
    for (const provider of [
      ChannelProviderType.TELEGRAM,
      ChannelProviderType.WHATSAPP_META,
    ]) {
      await sql(
        'INSERT INTO staff_channel_identities("organizationId","userId",provider,identifier) VALUES ($1,$2,$3,$4)',
        [owner.tenant_id, owner.user_id, provider, '987654'],
      );
      const result = await context.runWithTenant(owner.tenant_id, () =>
        channel.handleInboundMessage(
          owner.tenant_id,
          provider,
          '987654',
          '[Voice message]',
          { voiceId: 'note' },
        ),
      );
      expect(result.reply?.body).toContain('Please quote 100 boxes');
    }
    expect(voice).toHaveBeenCalledTimes(2);
    voice.mockRestore();
    download.mockRestore();
    for (let i = 0; i < 3; i++) {
      const result = await post({
        op: 'ask',
        message: 'Morning briefing',
      }).expect(201);
      expect(result.body.text).toContain('Please quote 100 boxes');
      expect(result.body.text).toContain('Payments');
    }
    const state = (await get(a)).body;
    expect(state.routines[0].cadence).toBe('suggested');
    const { id, plan } = state.routines[0];
    await post({ op: 'save', name: 'Daily', cadence: 'daily', plan }).expect(
      201,
    );
    await sql(
      "UPDATE agent_routines SET next_run=now()-interval '1 hour' WHERE id=$1",
      [id],
    );
    await Promise.all([
      app.get(BusinessScheduler).tick(),
      app.get(BusinessScheduler).tick(),
    ]);
    const scheduled = (await get(a)).body.runs.filter(
      (r: { source: string }) => r.source === 'schedule',
    );
    expect(scheduled).toHaveLength(1);
    expect(
      await sql('SELECT id FROM notifications WHERE entity_id=$1', [id]),
    ).toHaveLength(1);
    await post({ op: 'run', plan: { steps: ['send'] } }).expect(400);
    await post({
      op: 'save',
      name: 'Unsafe',
      cadence: 'heartbeat',
      plan: { steps: ['reply'] },
    }).expect(400);
    for (const run of state.runs.slice(0, 2))
      await post({ op: 'rate', id: run.id, helpful: false }).expect(201);
    expect((await get(a)).body.routines[0].cadence).toBe('paused');
    await post({
      op: 'save',
      name: 'Watch',
      cadence: 'heartbeat',
      plan,
    }).expect(201);
    for (let i = 0; i < 2; i++) {
      await sql(
        "UPDATE agent_routines SET next_run=now()-interval '1 hour' WHERE id=$1",
        [id],
      );
      await sql('DELETE FROM notifications WHERE entity_id=$1', [id]);
      await app.get(BusinessScheduler).tick();
      expect(
        await sql('SELECT id FROM notifications WHERE entity_id=$1', [id]),
      ).toHaveLength(i === 0 ? 1 : 0);
    }
    await post({ op: 'remove', kind: 'routine', id }).expect(201);
    await post({ op: 'remove', kind: 'memory', id: memories[0].id }).expect(
      201,
    );
    expect((await get(a)).body.memories).toHaveLength(0);
    expect((await get(b)).body.runs).toHaveLength(0);
  }, 60000);
});
