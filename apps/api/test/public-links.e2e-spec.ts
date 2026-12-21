import { SalesAlertsService } from '../src/modules/quotes/sales-alerts.service';
import { TemporalService } from '../src/modules/temporal/temporal.service';
import { Test, TestingModule } from '@nestjs/testing';
import { SchedulerRegistry } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { TenantContextService } from '../src/common/context/tenant-context.service';
import { InvoicesService } from '../src/modules/quotes/invoices.service';
import { QuoteOrderRecoveryService } from '../src/modules/quotes/quote-order-recovery.service';
import { QuotesService } from '../src/modules/quotes/quotes.service';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import type { AppConfig } from '../src/config/configuration';
import { AppModule } from './../src/app.module';

/**
 * Links that work without a session — a customer's quote link, a signed file
 * download — against a database that enforces row-level security.
 *
 * A request with no session has no tenant, and the database then shows no
 * rows at all. These routes find their row by an unguessable token instead,
 * so they must look it up outside any tenant and then act as the tenant the
 * row belongs to. Run as the NOBYPASSRLS app role, as in CI and production.
 */
describe('Public links (e2e)', () => {
  let app: NestExpressApplication;
  let cookie: string;

  const TIMEOUT = 60_000;
  const api = '/api/v1';
  const get = (path: string) =>
    request(app.getHttpServer()).get(`${api}${path}`).set('Cookie', [cookie]);
  const post = (path: string, body?: object) =>
    request(app.getHttpServer()).post(`${api}${path}`).set('Cookie', [cookie]).send(body ?? {});

  let quoteId: string;
  let customerId: string;
  let token: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication<NestExpressApplication>();
    const config = app.get(ConfigService<AppConfig, true>);
    app.setGlobalPrefix(config.get('apiPrefix', { infer: true }));
    app.use(cookieParser());
    app.set('trust proxy', 1);
    await app.init();
    // Drive the scheduled attempts explicitly, independent of minute boundaries.
    app.get(SchedulerRegistry).getCronJob('quote-order-recovery').stop();

    const register = await request(app.getHttpServer())
      .post(`${api}/auth/register`)
      .send({
        organizationName: 'Links E2E',
        firstName: 'Lin',
        lastName: 'Kerr',
        email: `links-${Date.now()}@example.com`,
        password: 'Password123!',
      })
      .expect(201);
    const set = register.headers['set-cookie'] as unknown as string[];
    cookie = set.find((c) => c.startsWith('crm_access_token='))!.split(';')[0];

    const item = await post('/catalog/items', { sku: 'LNK-1', name: 'Rigid box', listPrice: 120, standardCost: 50 }).expect(201);
    const resolved = await post('/catalog/resolve-lines', {
      lines: [{ kind: 'CATALOG_ITEM', catalogItemId: item.body.id, quantity: 2 }],
    }).expect(201);
    const customer = await post('/customers', { companyName: 'Al Noor Sweets' }).expect(201);
    customerId = customer.body.id;
    const quote = await post('/quotes', {
      customerId,
      title: 'Boxes for Al Noor',
      customerName: 'Al Noor Sweets',
      customerEmail: 'buyer@alnoor.example',
      items: resolved.body.lines,
    }).expect(201);
    quoteId = quote.body.id;
    // Only an approved quote can go to a customer, and approving one no
    // longer creates its order: that waits for the customer to accept.
    await post(`/quotes/${quoteId}/acceptance-link`).expect(400);
    await post(`/quotes/${quoteId}/signal`, { action: 'APPROVE' }).expect(201);
    const before = await get(`/quotes/${quoteId}/sales-order`).expect(200);
    expect(before.body.order).toBeNull();
    const link = await post(`/quotes/${quoteId}/acceptance-link`).expect(201);
    token = String(link.body.url).split('/q/')[1];
  }, TIMEOUT);

  afterAll(async () => {
    await app.close();
  }, TIMEOUT);

  it(
    'opens a quote from its link with no session',
    async () => {
      const view = await request(app.getHttpServer()).get(`${api}/public/quotes/${token}`).expect(200);
      expect(view.body.organizationName).toBe('Links E2E');
      expect(view.body).not.toHaveProperty('tenantId');
    },
    TIMEOUT,
  );

  it('recovers rolled-back staff provisioning once across concurrent workers', async () => {
    const db = app.get(DataSource);
    const context = app.get(TenantContextService);
    const recovery = app.get(QuoteOrderRecoveryService);
    const invoices = app.get(InvoicesService);
    const quote = await post('/quotes', {
      title: 'Order recovery',
      customerName: 'Recovery test',
      items: [{ id: 'test', type: 'product', description: 'Box', quantity: 2, unitPrice: 120, subtotal: 240 }],
    }).expect(201);
    const { id, tenantId } = quote.body;
    await post(`/quotes/${id}/signal`, { action: 'APPROVE' }).expect(201);

    const create = invoices.createFromQuote.bind(invoices);
    const fail = jest.spyOn(invoices, 'createFromQuote').mockImplementationOnce(async (...args) => {
      const result = await create(...args);
      if (result.invoicesRaised.length !== 1) throw new Error('Expected an invoice');
      throw new Error('Simulated failure before commit');
    });
    try {
      const accepted = await post(`/quotes/${id}/mark-accepted`, { name: 'Signed PO' }).expect(201);
      expect(accepted.body.orderRetryAt).toBeTruthy();
      expect(fail).toHaveBeenCalledTimes(1);
      await expect(fail.mock.results[0].value).rejects.toThrow('Simulated failure before commit');
    } finally {
      fail.mockRestore();
    }

    const foreignTenant = '11111111-1111-4111-8111-111111111111';
    await expect(context.runWithTenant(foreignTenant, () =>
      app.get(QuotesService).provisionAcceptedQuote(foreignTenant, id),
    )).rejects.toThrow(/not found/i);

    const counts = () => context.runWithTenant(tenantId, () => db.query(
      `SELECT (SELECT count(*)::int FROM sales_orders WHERE quote_id = $1) AS orders,
              (SELECT count(*)::int FROM invoices WHERE quote_id = $1) AS invoices`, [id],
    ));
    expect(await counts()).toEqual([{ orders: 0, invoices: 0 }]);
    const due = () => context.runWithTenant(tenantId, () => db.query(
      'UPDATE quotes SET order_retry_at = now() WHERE id = $1 AND order_retry_at IS NOT NULL', [id],
    ));
    await due();
    const attempt = jest.spyOn(app.get(QuotesService), 'provisionAcceptedQuote');
    try {
      attempt.mockRejectedValueOnce(new Error('Still unavailable'));
      await recovery.recover();
      const pending = await get(`/quotes/${id}`).expect(200);
      expect(pending.body.orderRetryCount).toBe(1);
      expect(Date.parse(pending.body.orderRetryAt)).toBeGreaterThan(Date.now());
      await recovery.recover();
      expect(attempt).toHaveBeenCalledTimes(1);
      await due();
      await Promise.all([recovery.recover(), recovery.recover()]);
      expect(attempt).toHaveBeenCalledTimes(2);
      expect(attempt).toHaveBeenLastCalledWith(tenantId, id);
      await context.runWithTenant(tenantId, () => app.get(QuotesService).provisionAcceptedQuote(tenantId, id));
      expect(await counts()).toEqual([{ orders: 1, invoices: 1 }]);
      const done = await get(`/quotes/${id}`).expect(200);
      expect(done.body.orderRetryAt).toBeNull();
      expect(done.body.orderRetryCount).toBe(0);
      const summary = await get('/quotes/dashboard').expect(200);
      expect(summary.body.winRate.won).toBe(1);
      expect(summary.body.approvals.count).toBe(0);
      const billing = await get('/invoices/dashboard').expect(200);
      expect(billing.body.revenue.series).toHaveLength(24);
      expect(billing.body.revenue.series[23].value).toBe(240);
      expect(billing.body.overdue.count).toBe(0);
      await get('/work-orders/dashboard').expect(200, { count: 0, overdue: 0, dueToday: 0 });
      await get('/inventory/dashboard').expect(200, { count: 0, empty: 0 });
    } finally {
      attempt.mockRestore();
    }
  }, TIMEOUT);

  it('reuses only staff-selected corrections from an approved AI quote', async () => {
    const temporal = jest.spyOn(app.get(TemporalService), "getClient").mockRejectedValue(new Error("offline"));
    try {
      const create = async (email: string) => (await post('/quotes', {
        title: 'Correction test', customerEmail: email, createdBy: 'AI',
        items: [{ id: 'line', type: 'product', description: 'Presentation sleeve', quantity: 10, unitPrice: 50 }],
      }).expect(201)).body;
      const source = await create('reorder@example.com');
      const target = await create('reorder@example.com');
      const unrelated = await create('elsewhere@example.com');
      const edit = { lineId: 'line', field: 'quantity', from: 10, to: 20 };
      const patch = (from: number) => request(app.getHttpServer())
        .patch(api + '/quotes/' + source.id).set('Cookie', [cookie])
        .send({ items: [{ ...source.items[0], quantity: 20 }], corrections: [{ ...edit, from }] });
      await patch(11).expect(400);
      expect((await get('/quotes/' + source.id)).body.items[0].quantity).toBe(10);
      const updated = await patch(10).expect(200);
      expect(updated.body).not.toHaveProperty('aiCorrections');
      const path = '/quotes/' + target.id + '/corrections';
      await get(path).expect(200, []);
      await post('/quotes/' + source.id + '/signal', { action: 'APPROVE' }).expect(201);
      await get('/quotes/' + unrelated.id + '/corrections').expect(200, []);
      const result = await get(path).expect(200);
      expect(result.body).toEqual([{ ...edit, quoteId: source.id, quoteNumber: source.quoteNumber, support: 1 }]);
      expect((await get('/quotes/' + target.id)).body.items[0].quantity).toBe(10);
    } finally { temporal.mockRestore(); }
  }, TIMEOUT);

  it('reports scoped call metrics and staff corrections without raw logs', async () => {
    await request(app.getHttpServer()).get(api + '/ai/control').expect(401);
    await get('/ai/control?period=bad').expect(400);
    const { tenantId } = (await get('/quotes/' + quoteId)).body;
    await app.get(TenantContextService).runWithTenant(tenantId, () => app.get(DataSource).query(`
      INSERT INTO ai_usage_logs ("organizationId",feature,provider,model,success,"estimatedCostUsd","durationMs","errorMessage","createdAt")
      VALUES ($1,'quote','test','one',true,0.002,150,NULL,now()),
             ($1,'quote','test','one',false,0,950,'sensitive detail',now()),
             ($1,'other','test','two',true,0.003,NULL,NULL,now()),
             ($1,'older','test','two',true,1,2000,NULL,now()-interval '8 days')`, [tenantId]));
    const result = await get('/ai/control?period=7d').expect(200);
    expect(result.body.totals).toMatchObject({ calls: 3, failed: 1, estimatedUsd: 0.005, p95Ms: 950 });
    expect(result.body.breakdown).toHaveLength(2);
    expect(result.body.quotes.corrections.quantity).toBe(1);
    expect(result.body.quotes.recent[0].field).toBe('quantity');
    expect(result.text).not.toContain('sensitive detail');
    expect((await get('/ai/control?period=30d')).body.totals.calls).toBe(4);
  }, TIMEOUT);

  it('distinguishes an unsent link from an overdue follow-up and prioritizes expiry', async () => {
    await request(app.getHttpServer()).get(api + '/sales-alerts').expect(401);
    const { tenantId } = (await get('/quotes/' + quoteId)).body;
    const adjust = (sql: string) => app.get(TenantContextService).runWithTenant(tenantId, () =>
      app.get(DataSource).query('UPDATE quotes SET ' + sql + ' WHERE id = $1', [quoteId]));
    await adjust("acceptance_expires_at=now()+interval '10 days'");
    await get('/sales-alerts').expect(200, []);
    await adjust("last_sent_at=now()-interval '4 days'");
    expect((await get('/sales-alerts').expect(200)).body).toEqual([
      expect.objectContaining({ id: quoteId, kind: 'FOLLOW_UP' }),
    ]);
    const alerts = app.get(SalesAlertsService);
    await alerts.notifyTenant(tenantId);
    await alerts.notifyTenant(tenantId);
    const notices = await app.get(TenantContextService).runWithTenant(tenantId, () =>
      app.get(DataSource).query("SELECT count(*)::int AS n FROM notifications WHERE tenant_id=$1 AND type='SALES_FOLLOW_UP'", [tenantId]));
    expect(notices).toEqual([{ n: 1 }]);
    await adjust("customer_response='DECLINED'");
    await get('/sales-alerts').expect(200, []);
    await adjust("customer_response=NULL, acceptance_expires_at=now()+interval '1 day'");
    expect((await get('/sales-alerts').expect(200)).body).toEqual([
      expect.objectContaining({ id: quoteId, kind: 'EXPIRING' }),
    ]);
  }, TIMEOUT);

  it(
    'accepts a quote from its link, once',
    async () => {
      const history = '/quotes/history-search';
      await request(app.getHttpServer()).post(api + history).send({ query: 'LNK-1' }).expect(401);
      await post(history, { query: 'LNK-1', tenantId: quoteId }).expect(400);
      const before = await post(history, { query: 'LNK-1' }).expect(200);
      expect(before.body.matches).toEqual([]);
      const accepted = await request(app.getHttpServer())
        .post(`${api}/public/quotes/${token}/accept`)
        .send({ name: 'Fatima Al Noor' })
        .expect(200);
      expect(accepted.body.acceptedByName).toBe('Fatima Al Noor');
      await request(app.getHttpServer())
        .post(`${api}/public/quotes/${token}/accept`)
        .send({ name: 'Someone Else' })
        .expect(400);
      const inside = await get(`/quotes/${quoteId}`).expect(200);
      expect(inside.body.acceptedByName).toBe('Fatima Al Noor');
      const found = await post(history, { query: 'LNK-1' }).expect(200);
      expect(found.body.matches[0]).toMatchObject({ quoteId, reason: 'sku', quantity: 2, unitPrice: 120 });
      expect(found.body.matches[0]).not.toHaveProperty('unitCost');
      const similar = await post(history, { query: 'cartons' }).expect(200);
      expect(similar.body.matches).toContainEqual(expect.objectContaining({ quoteId, reason: 'related' }));
      const translated = await post(history, { query: 'صندوق صلب' }).expect(200);
      expect(translated.body.matches[0]).toMatchObject({ quoteId, reason: 'semantic' });
      const excluded = await post(history, { query: 'LNK-1', excludeQuoteId: quoteId }).expect(200);
      expect(excluded.body.matches).toEqual([]);
      const other = await request(app.getHttpServer()).post(api + '/auth/register').send({
        organizationName: 'Other workspace', firstName: 'Other', lastName: 'Owner',
        email: `other-history-${Date.now()}@example.com`, password: 'Password123!',
      }).expect(201);
      const cookies = other.headers['set-cookie'] as unknown as string[];
      const otherCookie = cookies.find(c => c.startsWith('crm_access_token='))!.split(';')[0];
      const empty = await request(app.getHttpServer()).get(api + '/ai/control')
        .set('Cookie', [otherCookie]).expect(200);
      expect(empty.body.totals.calls).toBe(0);
      expect(empty.body.quotes.recent).toEqual([]);
      const isolated = await request(app.getHttpServer()).post(api + history)
        .set('Cookie', [otherCookie]).send({ query: 'صندوق صلب' }).expect(200);
      expect(isolated.body.matches).toEqual([]);
      const path = '/customers/' + customerId + '/memory';
      const save = (body: object, session = cookie) => request(app.getHttpServer())
        .put(api + path).set('Cookie', [session]).send(body);
      const memory = { revision: 0, preferences: 'صندوق صلب', requirements: 'Proof first', budget: { amount: 250, currency: 'AED' } };
      await request(app.getHttpServer()).get(api + path).expect(401);
      await request(app.getHttpServer()).get(api + path).set('Cookie', [otherCookie]).expect(404);
      await save(memory, otherCookie).expect(404);
      await save({ ...memory, budget: { amount: -1, currency: 'AED' } }).expect(400);
      await save(memory).expect(200, { revision: 1 });
      await save(memory).expect(409);
      const recalled = await get(path).expect(200);
      expect(recalled.body.confirmed).toEqual({ ...memory, revision: 1 });
      expect(recalled.body.history.orders).toHaveLength(1);
      expect(recalled.body.history.suggestions[0]).toMatchObject({ matchesPreferences: true, orderCount: 1 });
      expect((await get('/customers/' + customerId)).body).not.toHaveProperty('memory');
      await save({ revision: 1, preferences: '', requirements: '', budget: null }).expect(200);
      expect((await get(path)).body.history.suggestions).toEqual([]);
      // Accepting is what turns the approved quote into an order.
      const order = await get(`/quotes/${quoteId}/sales-order`).expect(200);
      expect(order.body.order?.quoteId).toBe(quoteId);
    },
    TIMEOUT,
  );

  it('finds open balances and stable reorder cycles without contacting customers', async () => {
    const source = (await get('/quotes/' + quoteId)).body;
    const sql = (text: string, args: unknown[]) => app.get(TenantContextService).runWithTenant(source.tenantId, () =>
      app.get(DataSource).query(text, args));
    await get('/sales-alerts').expect(200, []);
    await sql("UPDATE invoices SET due_date=now()-interval '3 days',paid_amount=amount-30,credited_amount=10 WHERE quote_id=$1", [quoteId]);
    expect((await get('/sales-alerts').expect(200)).body).toEqual([
      expect.objectContaining({ kind: 'PAYMENT_DUE', balance: 20 }),
    ]);
    await sql('UPDATE invoices SET credited_amount=30 WHERE quote_id=$1', [quoteId]);
    await get('/sales-alerts').expect(200, []);
    const temporal = jest.spyOn(app.get(TemporalService), 'getClient').mockRejectedValue(new Error('offline'));
    try {
      const ids = [quoteId];
      for (const n of [1,2]) {
        const q = await post('/quotes', { customerId, customerName: source.customerName, title: 'Repeat ' + n, items: source.items }).expect(201);
        await post('/quotes/' + q.body.id + '/signal', { action: 'APPROVE' }).expect(201);
        await post('/quotes/' + q.body.id + '/mark-accepted', { name: 'Buyer' }).expect(201);
        ids.push(q.body.id);
      }
      for (const [i,id] of ids.entries()) {
        await sql(`UPDATE sales_orders SET status='CLOSED',"createdAt"=now()-$2::int*interval '30 days' WHERE quote_id=$1`, [id,i+1]);
      }
      expect((await get('/sales-alerts').expect(200)).body).toEqual([
        expect.objectContaining({ kind: 'REORDER', intervalDays: 30, purchaseDates: [expect.any(String), expect.any(String), expect.any(String)] }),
      ]);
      await sql("UPDATE sales_orders SET status='OPEN' WHERE quote_id=$1", [quoteId]);
      await get('/sales-alerts').expect(200, []);
    } finally { temporal.mockRestore(); }
  }, TIMEOUT);

  it(
    'still refuses a link that is not one',
    async () => {
      await request(app.getHttpServer())
        .get(`${api}/public/quotes/${'x'.repeat(43)}`)
        .expect(404);
    },
    TIMEOUT,
  );

  it(
    'downloads a file through its signed link with no session, and not with a bad signature',
    async () => {
      // Large enough that a response written twice is cut off part-way.
      const body = Buffer.concat([
        Buffer.from('%PDF-1.4\n% artwork proof\n'),
        Buffer.alloc(300_000, 0x41),
        Buffer.from('\n%%EOF'),
      ]);
      const uploaded = await request(app.getHttpServer())
        .post(`${api}/attachments`)
        .query({ ownerType: 'QUOTE', ownerId: quoteId })
        .set('Cookie', [cookie])
        .attach('file', body, { filename: 'proof.pdf', contentType: 'application/pdf' })
        .expect(201);
      const link = await get(`/attachments/${uploaded.body.id}/link`).expect(200);
      const signed = new URL(link.body.url);

      const file = await request(app.getHttpServer()).get(`${signed.pathname}${signed.search}`).expect(200);
      expect(Buffer.from(file.body as Buffer).equals(body)).toBe(true);
      expect(file.headers['content-type']).toMatch(/^application\/pdf/);
      expect(file.headers['content-disposition']).toMatch(/^attachment/);

      signed.searchParams.set('token', 'forged');
      await request(app.getHttpServer()).get(`${signed.pathname}${signed.search}`).expect(401);
    },
    TIMEOUT,
  );
});
