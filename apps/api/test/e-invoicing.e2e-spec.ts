import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { App } from 'supertest/types';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import type { AppConfig } from '../src/config/configuration';
import { AppModule } from './../src/app.module';

/**
 * UAE e-invoicing, end to end: what is missing is listed, the file is made
 * and kept, the provider's answer is recorded, and an invoice that is out can
 * no longer be voided, only credited.
 */
describe('UAE e-invoicing (e2e)', () => {
  let app: INestApplication<App>;
  let cookie: string;
  let otherCookie: string;

  const TIMEOUT = 90_000;
  const api = '/api/v1';

  const http = (
    method: 'get' | 'post' | 'put' | 'patch',
    path: string,
    body?: object,
    as = cookie,
  ) => {
    const req = request(app.getHttpServer())
      [method](`${api}${path}`)
      .set('Cookie', [as]);
    return body ? req.send(body) : req;
  };
  const register = async (organizationName: string) => {
    const res = await request(app.getHttpServer())
      .post(`${api}/auth/register`)
      .send({
        organizationName,
        firstName: 'Noor',
        lastName: 'Einvoice',
        email: `einv-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
        password: 'Password123!',
        baseCurrency: 'AED',
        country: 'AE',
      })
      .expect(201);
    const set = res.headers['set-cookie'] as unknown as string[];
    return set.find((c) => c.startsWith('crm_access_token='))!.split(';')[0];
  };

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
    cookie = await register('E-invoice E2E');
    otherCookie = await register('E-invoice Other E2E');
  }, TIMEOUT);

  afterAll(async () => {
    await app.close();
  }, TIMEOUT);

  const invoiceFor = async (customerId: string) => {
    const quote = await http('post', '/quotes', {
      customerId,
      title: 'Boxes',
      customerName: 'Buyer LLC',
      customerEmail: 'buyer@example.com',
      items: [
        {
          id: 'l1',
          type: 'product',
          description: 'Rigid box',
          quantity: 100,
          uom: 'Units',
          unitPrice: 10,
          taxRate: 5,
        },
      ],
    }).expect(201);
    const signalled = await http('post', `/quotes/${quote.body.id}/signal`, {
      action: 'APPROVE',
    });
    expect(signalled.status).toBeLessThan(300);
    const link = await http('post', `/quotes/${quote.body.id}/acceptance-link`);
    const token = String(link.body.url).split('/q/')[1];
    const accepted = await request(app.getHttpServer())
      .post(`${api}/public/quotes/${token}/accept`)
      .send({ name: 'Buyer' });
    expect(accepted.status).toBeLessThan(300);
    const invoices = await http('get', '/invoices').expect(200);
    const rows = Array.isArray(invoices.body)
      ? invoices.body
      : invoices.body.data;
    const invoice = rows.find(
      (i: { quoteId: string }) => i.quoteId === quote.body.id,
    );
    expect(invoice).toBeDefined();
    return invoice as { id: string; invoiceNumber: string };
  };

  it(
    'takes an invoice from missing details to accepted, then only lets it be credited',
    async () => {
      const customer = await http('post', '/customers', {
        companyName: 'Buyer LLC',
        country: 'AE',
        taxId: '100765432100003',
      }).expect(201);
      const setUp = async () => {
        await http('patch', '/organization', {
          country: 'AE',
          taxId: '100123456700003',
          legalName: 'E-invoice E2E LLC',
          registrationNumber: '123456',
          addressLine1: 'Al Quoz 3',
          city: 'Dubai',
        }).expect(200);
        const branches = await http('get', '/branches').expect(200);
        const head = branches.body.find(
          (b: { isHeadOffice: boolean }) => b.isHeadOffice,
        );
        await (head
          ? http('put', `/branches/${head.id}`, {
              name: head.name,
              emirate: 'DXB',
              isHeadOffice: true,
            })
          : http('post', '/branches', {
              name: 'Head office',
              emirate: 'DXB',
              isHeadOffice: true,
            }));
      };
      await setUp();
      const invoice = await invoiceFor(customer.body.id);
      const state = () =>
        http(
          'get',
          `/e-invoices/document?type=INVOICE&id=${invoice.id}`,
        ).expect(200);
      const prepare = () =>
        http('post', '/e-invoices', {
          documentType: 'INVOICE',
          documentId: invoice.id,
        });

      // Everything missing is listed, and no file is made.
      const before = await state();
      expect(before.body.applies).toBe(true);
      expect(
        before.body.problems.map((p: { message: string }) => p.message),
      ).toEqual(
        expect.arrayContaining([
          "Add the customer's trade licence or registration number",
          "Set the customer's emirate",
          'Say what kind of document your registration number comes from',
        ]),
      );
      await prepare().expect(422);

      await http('put', '/e-invoices/settings', {
        legalIdType: 'TL',
        legalIdAuthority: 'Dubai Economy',
        startDate: '2026-01-01',
        providerName: 'Test ASP',
      }).expect(200);
      await http('patch', `/customers/${customer.body.id}`, {
        addressLine1: 'Industrial Area 5',
        city: 'Sharjah',
        emirate: 'SHJ',
        legalIdType: 'TL',
        legalId: '654321',
        legalIdAuthority: 'Sharjah EDD',
      }).expect(200);
      expect((await state()).body.problems).toEqual([]);

      const made = await prepare().expect(201);
      expect(made.body.status).toBe('READY');
      const file = await http('get', `/e-invoices/${made.body.id}/xml`)
        .buffer(true)
        .expect(200);
      const xml = Buffer.isBuffer(file.body) ? file.body.toString() : file.text;
      expect(xml).toContain(
        `<cbc:ID>${invoice.invoiceNumber}</cbc:ID><cbc:UUID>${made.body.id}</cbc:UUID>`,
      );
      expect(xml).toContain(
        '<cbc:PayableAmount currencyID="AED">1050.00</cbc:PayableAmount>',
      );

      // Another company sees none of it.
      await http(
        'get',
        `/e-invoices/${made.body.id}/xml`,
        undefined,
        otherCookie,
      ).expect(404);
      await http(
        'get',
        `/e-invoices/document?type=INVOICE&id=${invoice.id}`,
        undefined,
        otherCookie,
      ).expect(404);
      await http(
        'post',
        `/e-invoices/${made.body.id}/status`,
        { status: 'SENT' },
        otherCookie,
      ).expect(404);

      const mark = (body: object) =>
        http('post', `/e-invoices/${made.body.id}/status`, body);
      await mark({ status: 'ACCEPTED' }).expect(409); // It has not been sent.
      await mark({ status: 'SENT' }).expect(201);
      await prepare().expect(409);
      const voided = await http('post', `/invoices/${invoice.id}/void`, {
        reason: 'Mistake',
      }).expect(400);
      expect(voided.body.message).toMatch(/credit note/);

      // Rejected: it must say why, and can then be made again.
      await mark({ status: 'REJECTED' }).expect(400);
      await mark({ status: 'REJECTED', message: 'Bad licence number' }).expect(
        201,
      );
      const again = await prepare().expect(201);
      expect(again.body).toMatchObject({
        id: made.body.id,
        status: 'READY',
        message: null,
      });
      await mark({ status: 'SENT' }).expect(201);
      const accepted = await mark({
        status: 'ACCEPTED',
        reference: 'ASP-1',
      }).expect(201);
      expect(accepted.body.reference).toBe('ASP-1');
      await mark({ status: 'READY' }).expect(409);

      // The credit note, with its own reason, against the invoice.
      const draft = await http('post', `/invoices/${invoice.id}/credit-notes`, {
        reason: 'Returned',
        netAmount: 100,
      }).expect(201);
      const issued = await http('post', `/credit-notes/${draft.body.id}/issue`);
      expect(issued.status).toBeLessThan(300);
      const credit = { documentType: 'CREDIT_NOTE', documentId: draft.body.id };
      await http('post', '/e-invoices', credit).expect(422);
      const creditFile = await http('post', '/e-invoices', {
        ...credit,
        creditReason: 'DL8.61.1.D',
      }).expect(201);
      const creditXml = await http(
        'get',
        `/e-invoices/${creditFile.body.id}/xml`,
      )
        .buffer(true)
        .expect(200);
      const creditText = Buffer.isBuffer(creditXml.body)
        ? creditXml.body.toString()
        : creditXml.text;
      expect(creditText).toContain(
        `<cac:InvoiceDocumentReference><cbc:ID>${invoice.invoiceNumber}</cbc:ID>`,
      );

      const list = await http('get', '/e-invoices').expect(200);
      expect(
        list.body.map((d: { documentType: string; status: string }) => [
          d.documentType,
          d.status,
        ]),
      ).toEqual(
        expect.arrayContaining([
          ['CREDIT_NOTE', 'READY'],
          ['INVOICE', 'ACCEPTED'],
        ]),
      );
    },
    TIMEOUT,
  );
});
