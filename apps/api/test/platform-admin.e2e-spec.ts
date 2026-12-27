import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource } from 'typeorm';
import type { CompanyDetailDto, OwnerInviteDto } from '@saas/shared';
import { AppModule } from '../src/app.module';
import { TenantContextService } from '../src/common/context/tenant-context.service';
import type { AppConfig } from '../src/config/configuration';
import { AiService } from '../src/modules/ai/ai.service';
import { BillingService } from '../src/modules/billing/billing.service';
import { ChannelsService } from '../src/modules/channels/channels.service';
import { ChannelProviderType } from '../src/modules/channels/entities/channel-config.entity';

const PASSWORD = 'Password123!';

/** Runs against Postgres with row-level security on, as the restricted app role. */
describe('Platform admin', () => {
  let app: NestExpressApplication;
  let db: DataSource;
  let context: TenantContextService;
  let admin: { cookie: string; org: string; user: string };

  const sql = <T = Record<string, any>>(q: string, args: unknown[] = []) =>
    context.runAsSystem(() => db.query<T[]>(q, args));
  const http = () => request(app.getHttpServer());
  const call = (
    method: 'get' | 'post' | 'put',
    path: string,
    cookie: string,
    body?: object,
  ) => {
    const req = http()[method](`/api/v1${path}`).set('Cookie', cookie);
    return body ? req.send(body) : req;
  };
  const cookieOf = (res: request.Response, name = 'crm_access_token') =>
    (res.headers['set-cookie'] as unknown as string[])
      .find((c) => c.startsWith(`${name}=`))!
      .split(';')[0];

  async function signUp(name: string) {
    const email = `${randomUUID()}@example.com`;
    const res = await http()
      .post('/api/v1/auth/register')
      .send({
        organizationName: name,
        firstName: 'Olive',
        lastName: 'Owner',
        email,
        password: PASSWORD,
        country: 'AE',
      })
      .expect(201);
    return {
      email,
      org: res.body.organization.id as string,
      user: res.body.user.id as string,
      session: res.body,
      cookie: cookieOf(res),
      refresh: cookieOf(res, 'crm_refresh_token'),
    };
  }
  const detail = async (id: string) =>
    (await call('get', `/platform/companies/${id}`, admin.cookie).expect(200))
      .body as CompanyDetailDto;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    app.use(cookieParser());
    app.setGlobalPrefix(
      app.get(ConfigService<AppConfig, true>).get('apiPrefix', { infer: true }),
    );
    await app.init();
    db = app.get(DataSource);
    context = app.get(TenantContextService);
    admin = await signUp('Kerf HQ');
    await sql('INSERT INTO platform_admins (user_id) VALUES ($1)', [
      admin.user,
    ]);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  }, 30_000);

  it('refuses a company owner on every route', async () => {
    const owner = await signUp('Nosy Prints');
    expect(owner.session.isPlatformAdmin).toBe(false);
    const other = `/platform/companies/${admin.org}`;
    const refused: ['get' | 'post' | 'put', string, object?][] = [
      ['get', '/platform/companies'],
      ['get', other],
      ['post', '/platform/companies', {}],
      ['post', `${other}/owner-invite`, {}],
      ['post', `${other}/suspend`, { reason: 'x' }],
      ['post', `${other}/reactivate`],
      [
        'put',
        `${other}/subscription`,
        { status: 'ACTIVE', planCode: 'growth' },
      ],
    ];
    for (const [method, path, body] of refused) {
      const res = await call(method, path, owner.cookie, body);
      expect([path, res.status]).toEqual([path, 403]);
    }
    await http().get('/api/v1/platform/companies').expect(401);
  });

  it('tells the web app who is a platform admin', async () => {
    const me = await call('get', '/auth/me', admin.cookie).expect(200);
    expect(me.body.isPlatformAdmin).toBe(true);
  });

  it('sets up a company and lets its owner in through the link', async () => {
    const email = `${randomUUID()}@example.com`;
    const name = `Vendor ${randomUUID()}`;
    const company = {
      organizationName: name,
      firstName: 'Vera',
      lastName: 'Vendor',
      email,
      baseCurrency: 'AED',
      country: 'AE',
    };
    const first = (
      await call('post', '/platform/companies', admin.cookie, company).expect(
        201,
      )
    ).body as OwnerInviteDto;
    // The console mail provider only logs, so the admin must be told.
    expect(first.emailSent).toBe(false);

    const waiting = await call(
      'get',
      `/platform/companies?status=not_joined&search=${encodeURIComponent(email)}`,
      admin.cookie,
    ).expect(200);
    expect(waiting.body.meta.total).toBe(1);
    expect(waiting.body.items[0]).toMatchObject({
      id: first.id,
      name,
      activeUsers: 0,
      owner: { name: 'Vera Vendor', email, joined: false },
      billing: { status: 'TRIALING' },
    });

    // A second invite replaces the first.
    const second = (
      await call(
        'post',
        `/platform/companies/${first.id}/owner-invite`,
        admin.cookie,
        { firstName: 'Vera', lastName: 'Vendor', email },
      ).expect(201)
    ).body as OwnerInviteDto;
    const accept = (url: string) =>
      http()
        .post('/api/v1/auth/accept-invite')
        .send({
          token: new URL(url).searchParams.get('token'),
          password: PASSWORD,
        });
    await accept(first.acceptUrl).expect(400);
    const joined = await accept(second.acceptUrl).expect(200);
    expect(joined.body.organization.id).toBe(first.id);
    expect(joined.body.isPlatformAdmin).toBe(false);
    expect(joined.body.permissions.length).toBeGreaterThan(50);
    // The company works like one that signed itself up.
    await call('get', '/billing/subscription', cookieOf(joined)).expect(200);
    const accounts = await sql(
      'SELECT 1 FROM ledger_accounts WHERE tenant_id = $1',
      [first.id],
    );
    expect(accounts.length).toBeGreaterThan(10);

    const after = await detail(first.id);
    expect(after.owner).toMatchObject({ email, joined: true });
    expect(after.users).toHaveLength(1);
    expect(after.history.map((h) => h.action)).toEqual([
      'platform.owner_invite',
      'platform.companies',
    ]);
    // Neither the link nor its token is written to the log.
    expect(JSON.stringify(after.history)).not.toContain('accept-invite');

    await call(
      'post',
      `/platform/companies/${first.id}/owner-invite`,
      admin.cookie,
      { firstName: 'A', lastName: 'B', email: `${randomUUID()}@example.com` },
    ).expect(400);
  });

  it('creates nothing when the owner already has an account', async () => {
    const owner = await signUp('Taken');
    const name = `Never ${randomUUID()}`;
    await call('post', '/platform/companies', admin.cookie, {
      organizationName: name,
      firstName: 'A',
      lastName: 'B',
      email: owner.email,
      country: 'AE',
    }).expect(400);
    expect(
      await sql('SELECT 1 FROM organizations WHERE name = $1', [name]),
    ).toHaveLength(0);
  });

  it('suspends one company, everywhere, and lifts it again', async () => {
    const shop = await signUp('Late Payer');
    const neighbour = await signUp('Good Payer');
    const login = () =>
      http()
        .post('/api/v1/auth/login')
        .send({ email: shop.email, password: PASSWORD });
    // Remembers "not restricted", which the suspension must undo at once.
    const billing = app.get(BillingService);
    const restricted = async () =>
      (
        await context.runWithTenant(shop.org, () =>
          billing.restrictionFor(shop.org),
        )
      ).restricted;
    expect(await restricted()).toBe(false);
    await sql(
      `INSERT INTO channel_configs ("organizationId", provider, "isEnabled", "webhookSecret") VALUES ($1, 'TELEGRAM', true, 's')`,
      [shop.org],
    );
    const inbound = () =>
      app
        .get(ChannelsService)
        .processInboundWebhook(
          shop.org,
          ChannelProviderType.TELEGRAM,
          { 'x-telegram-bot-api-secret-token': 'wrong' },
          { update_id: 1 },
          Buffer.from('{}'),
        );
    // Read far enough to be turned down for its signature.
    await expect(inbound()).rejects.toThrow('signature');

    const suspend = () =>
      call('post', `/platform/companies/${shop.org}/suspend`, admin.cookie, {
        reason: 'Three months unpaid',
      });
    await suspend().expect(204);
    await suspend().expect(400);

    const blocked = await call('get', '/auth/me', shop.cookie).expect(401);
    expect(blocked.body.message).toContain('suspended');
    const refused = await login().expect(401);
    expect(refused.body.message).toContain('suspended');
    await http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', shop.refresh)
      .expect(401);
    expect(await restricted()).toBe(true);
    await expect(inbound()).resolves.toEqual({ ignored: true });
    await expect(
      context.runWithTenant(shop.org, () =>
        app
          .get(AiService)
          .generateText(
            'test',
            { messages: [{ role: 'user', content: 'hi' }] },
            { organizationId: shop.org },
          ),
      ),
    ).rejects.toThrow('suspended');
    // A wrong password still says only that.
    const guess = await http()
      .post('/api/v1/auth/login')
      .send({ email: shop.email, password: 'Wrong12345!' })
      .expect(401);
    expect(guess.body.message).not.toContain('suspended');

    await call('get', '/auth/me', neighbour.cookie).expect(200);
    const list = await call(
      'get',
      '/platform/companies?status=suspended&limit=100',
      admin.cookie,
    ).expect(200);
    const ids = list.body.items.map((c: { id: string }) => c.id);
    expect(ids).toContain(shop.org);
    expect(ids).not.toContain(neighbour.org);

    await call(
      'post',
      `/platform/companies/${shop.org}/reactivate`,
      admin.cookie,
    ).expect(204);
    await login().expect(200);
    expect(await restricted()).toBe(false);

    const { history } = await detail(shop.org);
    expect(history.map((h) => h.action)).toEqual([
      'platform.reactivate',
      'platform.suspend',
    ]);
    expect(history[1].details).toEqual({ reason: 'Three months unpaid' });
    // The company's own activity log says nothing about it.
    expect(
      await sql(
        `SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND subject_type = 'PLATFORM'`,
        [shop.org],
      ),
    ).toHaveLength(0);
  }, 30_000);

  it('will not suspend the admin’s own company', async () => {
    await call(
      'post',
      `/platform/companies/${admin.org}/suspend`,
      admin.cookie,
      { reason: 'Oops' },
    ).expect(400);
    await call('get', '/auth/me', admin.cookie).expect(200);
  });

  it('sets a trial and a plan by hand, but not over Stripe', async () => {
    const shop = await signUp('Pays by transfer');
    const put = (body: object) =>
      call(
        'put',
        `/platform/companies/${shop.org}/subscription`,
        admin.cookie,
        body,
      );
    await put({ status: 'TRIALING', trialLastDay: '2020-01-01' }).expect(400);
    await put({ status: 'TRIALING', trialLastDay: '2099-03-31' }).expect(204);
    expect((await detail(shop.org)).billing).toEqual({
      status: 'TRIALING',
      planName: null,
      // Midnight in Dubai at the end of the last day.
      trialEndsAt: '2099-03-31T20:00:00.000Z',
    });
    await put({ status: 'ACTIVE', planCode: 'nope' }).expect(404);
    await put({ status: 'ACTIVE', planCode: 'growth' }).expect(204);
    expect((await detail(shop.org)).billing).toMatchObject({
      status: 'ACTIVE',
      planName: 'Growth',
    });

    await sql(
      `UPDATE subscriptions SET provider = 'stripe', provider_subscription_id = $2 WHERE tenant_id = $1`,
      [shop.org, randomUUID()],
    );
    await put({ status: 'TRIALING', trialLastDay: '2099-03-31' }).expect(400);
    expect((await detail(shop.org)).billingManagedByProvider).toBe(true);
  });

  it('answers 404 for a company that does not exist', async () => {
    const path = `/platform/companies/${randomUUID()}`;
    await call('get', path, admin.cookie).expect(404);
    await call('post', `${path}/suspend`, admin.cookie, {
      reason: 'x',
    }).expect(404);
    await call('put', `${path}/subscription`, admin.cookie, {
      status: 'ACTIVE',
      planCode: 'growth',
    }).expect(404);
  });
});
