import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { validateHeaderValue } from 'node:http';
import { Readable } from 'node:stream';
import request from 'supertest';
import { AttachmentsController } from './attachments.controller';
import { AttachmentsService } from './attachments.service';
import { attachmentDisposition } from './filenames';

const FILE_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '22222222-2222-4222-8222-222222222222';
const ARABIC = 'عرض سعر – نهائي.pdf';

describe('attachmentDisposition', () => {
  it.each([ARABIC, 'Quote – final.pdf', 'naïve "draft".pdf', 'plain.pdf'])(
    'is a valid header value for %s, with the real name in filename*',
    (name) => {
      const value = attachmentDisposition(name);
      expect(() => validateHeaderValue('Content-Disposition', value)).not.toThrow();
      expect(value).toMatch(/^attachment; filename="[\x20-\x7e]*"; filename\*=UTF-8''/);
      const encoded = value.split("filename*=UTF-8''")[1];
      expect(decodeURIComponent(encoded)).toBe(name);
    },
  );

  it('keeps accents readable in the ASCII fallback', () => {
    expect(attachmentDisposition('café.pdf')).toContain('filename="cafe.pdf"');
  });
});

describe('AttachmentsController file names', () => {
  let app: INestApplication;
  const attachments = {
    download: jest.fn(),
    upload: jest.fn(async () => ({ id: FILE_ID })),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AttachmentsController],
      providers: [{ provide: AttachmentsService, useValue: attachments }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('downloads a file whose name is not Latin-1', async () => {
    attachments.download.mockResolvedValue({
      contentType: 'application/pdf',
      filename: ARABIC,
      body: Readable.from([Buffer.from('%PDF-1.4')]),
    });

    const res = await request(app.getHttpServer())
      .get(`/attachments/${FILE_ID}/download?expires=1&token=t`)
      .expect(200);

    expect(res.headers['content-disposition']).toBe(attachmentDisposition(ARABIC));
  });

  it('reads an uploaded file name as UTF-8', async () => {
    await request(app.getHttpServer())
      .post(`/attachments?ownerType=QUOTE&ownerId=${OWNER_ID}`)
      .attach('file', Buffer.from('%PDF-1.4'), {
        filename: ARABIC,
        contentType: 'application/pdf',
      })
      .expect(201);

    const file = (attachments.upload.mock.calls[0] as unknown[])[3] as {
      originalname: string;
    };
    expect(file.originalname).toBe(ARABIC);
  });
});
