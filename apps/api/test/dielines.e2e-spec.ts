import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { App } from 'supertest/types';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import { DRAFT_NOTE, type DielineSpec } from '@saas/shared';
import type { AppConfig } from '../src/config/configuration';
import { AiService } from '../src/modules/ai/ai.service';
import { answerForm } from '../src/modules/dielines/testing/answer-form';
import { AppModule } from './../src/app.module';

/**
 * Die lines end to end against a real database. The model is scripted: this
 * proves the path from a request to an approved file, not the reading itself.
 */
describe('Die lines (e2e)', () => {
  let app: INestApplication<App>;
  let cookie: string;
  let otherCookie: string;
  const TIMEOUT = 90_000;
  const api = '/api/v1';

  const http = (
    method: 'get' | 'post' | 'put' | 'delete',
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
        lastName: 'Dieline',
        email: `dl-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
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
    cookie = await register('Die line E2E');
    otherCookie = await register('Die line Other E2E');
  }, TIMEOUT);

  afterAll(async () => {
    await app.close();
  }, TIMEOUT);

  const spec: DielineSpec = {
    title: 'Oval dates box',
    style: 'rigid_shoulder',
    footprint: 'oval',
    length_mm: 240,
    width_mm: 150,
    height_mm: 60,
    sizes_are: 'inside',
    covering: 'pu_leather',
  };

  it(
    'goes from a request to an approved file, and back to a draft when it changes',
    async () => {
      const ai = jest
        .spyOn(app.get(AiService), 'generateStructured')
        .mockResolvedValue({
          data: { boxes: [answerForm(spec, ['A gold ribbon.'])] },
          model: 'stub-model',
        } as never);
      const read = await request(app.getHttpServer())
        .post(`${api}/dielines/read`)
        .set('Cookie', [cookie])
        .field(
          'request',
          'Oval box 24 x 15 cm in PU leather with a gold ribbon',
        )
        .expect(201);
      ai.mockRestore();
      expect(read.body).toHaveLength(1);
      const id = String(read.body[0].id);
      expect(read.body[0]).toMatchObject({
        number: expect.stringMatching(/^DL-\d{4}-0001$/),
        status: 'DRAFT',
        ready: true,
        source: 'REQUEST',
      });

      const opened = await http('get', `/dielines/${id}`).expect(200);
      expect(opened.body).toMatchObject({
        revision: 1,
        notCovered: ['A gold ribbon.'],
        unconfirmedSizes: ['height 60 mm'],
      });
      expect(opened.body.drawing.ok).toBe(true);

      const draft = await http('get', `/dielines/${id}/file?format=dxf`)
        .buffer(true)
        .expect(200);
      expect(draft.headers['content-disposition']).toContain('r1-DRAFT.dxf');
      expect(String(draft.text ?? draft.body)).toContain(DRAFT_NOTE);

      // A size nobody wrote has to be confirmed, and a stale page cannot approve.
      await http('post', `/dielines/${id}/approve`, { revision: 1 }).expect(
        400,
      );
      await http('post', `/dielines/${id}/approve`, {
        revision: 2,
        sizesConfirmed: true,
      }).expect(409);
      const approved = await http('post', `/dielines/${id}/approve`, {
        revision: 1,
        sizesConfirmed: true,
      }).expect(200);
      expect(approved.body).toMatchObject({
        status: 'APPROVED',
        approvedBy: 'Noor Dieline',
        unconfirmedSizes: [],
      });
      expect(approved.body.drawing).toEqual(opened.body.drawing);
      const final = await http('get', `/dielines/${id}/file?format=svg`)
        .buffer(true)
        .expect(200);
      expect(final.headers['content-disposition']).toContain('r1-approved.svg');
      await http('delete', `/dielines/${id}`).expect(409);

      const changed = await http('put', `/dielines/${id}`, {
        spec: { ...spec, height_mm: 70 },
      }).expect(200);
      expect(changed.body).toMatchObject({
        status: 'DRAFT',
        revision: 2,
        approvedBy: null,
        approvedAt: null,
      });
      await http('delete', `/dielines/${id}`).expect(204);
      await http('get', `/dielines/${id}`).expect(404);
    },
    TIMEOUT,
  );

  it(
    'refuses to approve a box with a failed check, and says which',
    async () => {
      const made = await http('post', '/dielines', {
        spec: { ...spec, height_mm: null },
      }).expect(201);
      expect(made.body.ready).toBe(false);
      const refused = await http('post', `/dielines/${made.body.id}/approve`, {
        revision: 1,
      }).expect(422);
      expect(refused.body.message).toContain('What is the height');
      await http('get', `/dielines/${made.body.id}/file?format=pdf`).expect(
        422,
      );
      await http('get', `/dielines/${made.body.id}/file?format=exe`).expect(
        400,
      );
    },
    TIMEOUT,
  );

  it(
    'keeps one company out of another’s die lines',
    async () => {
      const made = await http('post', '/dielines', { spec }).expect(201);
      const id = String(made.body.id);
      await http('get', `/dielines/${id}`, undefined, otherCookie).expect(404);
      await http('put', `/dielines/${id}`, { spec }, otherCookie).expect(404);
      await http(
        'get',
        `/dielines/${id}/file?format=dxf`,
        undefined,
        otherCookie,
      ).expect(404);
      const list = await http(
        'get',
        '/dielines',
        undefined,
        otherCookie,
      ).expect(200);
      expect(list.body).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'draws the box a quote line was costed for',
    async () => {
      const added = await http(
        'post',
        '/catalog/starter-templates/rigid-box/install',
      );
      const templates = await http('get', '/catalog/templates').expect(200);
      const template = (templates.body.data ?? templates.body).find(
        (t: { templateKey: string }) => t.templateKey === 'rigid-box',
      );
      expect([added.status, template]).toEqual([
        expect.any(Number),
        expect.anything(),
      ]);
      const quote = await http('post', '/quotes', {
        title: 'Boxes',
        customerName: 'Example Buyer',
        customerEmail: 'buyer@example.com',
        items: [
          {
            id: 'l1',
            type: 'product',
            description: 'Rigid gift box',
            quantity: 500,
            uom: 'Units',
            unitPrice: 10,
            taxRate: 5,
            templateId: template.id,
            parameters: {
              length_mm: 200,
              width_mm: 150,
              height_mm: 60,
              board_thickness_mm: 2,
              turn_in_mm: 15,
            },
          },
          {
            id: 'l2',
            type: 'product',
            description: 'Delivery',
            quantity: 1,
            uom: 'Units',
            unitPrice: 50,
            taxRate: 5,
          },
        ],
      }).expect(201);
      const made = await http('post', '/dielines/from-quote-line', {
        quoteId: quote.body.id,
        lineId: 'l1',
      }).expect(201);
      expect(made.body).toMatchObject({
        source: 'QUOTE',
        ready: true,
        quoteId: quote.body.id,
        quoteNumber: quote.body.quoteNumber,
        spec: { style: 'rigid_lid_and_base', length_mm: 200 },
      });
      const onQuote = await http(
        'get',
        `/dielines?quoteId=${quote.body.id}`,
      ).expect(200);
      expect(onQuote.body).toHaveLength(1);
      await http('post', '/dielines/from-quote-line', {
        quoteId: quote.body.id,
        lineId: 'l2',
      }).expect(422);
      await http(
        'post',
        '/dielines/from-quote-line',
        { quoteId: quote.body.id, lineId: 'l1' },
        otherCookie,
      ).expect(404);
    },
    TIMEOUT,
  );
});
