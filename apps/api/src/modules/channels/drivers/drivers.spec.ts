import { createHmac } from 'crypto';
import * as nodemailer from 'nodemailer';
import { Resend } from 'resend';
import { TELEGRAM_SECRET_REGISTERED, TelegramDriver } from './telegram.driver';
import { MetaWhatsAppDriver } from './meta-whatsapp.driver';
import { EmailSmtpDriver } from './email-smtp.driver';
import { EmailResendDriver } from './email-resend.driver';

jest.mock('nodemailer');
jest.mock('resend');

describe('Channel Drivers', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe('TelegramDriver', () => {
    let driver: TelegramDriver;

    beforeEach(() => {
      driver = new TelegramDriver();
    });

    describe('testConnection', () => {
      it('returns success true when botToken is valid', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue({
            ok: true,
            result: { username: 'TestBot' },
          }),
        } as any);

        const res = await driver.testConnection({ botToken: '12345:ABC' });
        expect(res).toEqual({
          success: true,
          message: 'Connected to Telegram bot @TestBot',
        });
        expect(global.fetch).toHaveBeenCalledWith(
          'https://api.telegram.org/bot12345:ABC/getMe',
        );
      });

      it('returns success false when botToken is invalid', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue({
            ok: false,
            description: 'Unauthorized',
          }),
        } as any);

        const res = await driver.testConnection({ botToken: 'invalid' });
        expect(res).toEqual({
          success: false,
          message: 'Unauthorized',
        });
      });

      it('handles missing botToken gracefully', async () => {
        const res = await driver.testConnection({});
        expect(res.success).toBe(false);
        expect(res.message).toContain('Missing botToken');
      });

      it('handles fetch network error', async () => {
        global.fetch = jest.fn().mockRejectedValue(new Error('Network error'));
        const res = await driver.testConnection({ botToken: '123' });
        expect(res).toEqual({
          success: false,
          message: 'Network error',
        });
      });
    });

    describe('sendMessage', () => {
      it('sends message successfully', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue({
            ok: true,
            result: { message_id: 999 },
          }),
        } as any);

        const res = await driver.sendMessage(
          { botToken: '12345:ABC' },
          { recipient: '123456', body: 'Hello Telegram' },
        );

        expect(res.externalId).toBe('999');
        expect(global.fetch).toHaveBeenCalledWith(
          'https://api.telegram.org/bot12345:ABC/sendMessage',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({ chat_id: '123456', text: 'Hello Telegram' }),
          }),
        );
      });

      it('throws error when API returns ok=false', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue({
            ok: false,
            description: 'Chat not found',
          }),
        } as any);

        await expect(
          driver.sendMessage(
            { botToken: '123' },
            { recipient: 'bad_id', body: 'Hi' },
          ),
        ).rejects.toThrow('Chat not found');
      });

      it('throws error when credentials missing botToken', async () => {
        await expect(
          driver.sendMessage({}, { recipient: '123', body: 'Hi' }),
        ).rejects.toThrow('Missing botToken');
      });
    });

    describe('parseWebhookPayload', () => {
      it('parses valid incoming text message', async () => {
        const payload = {
          message: {
            message_id: 42,
            chat: { id: 1001 },
            text: 'Hello bot',
          },
        };
        const parsed = await driver.parseWebhookPayload({}, {}, payload);
        expect(parsed).toEqual({
          senderIdentifier: '1001',
          senderName: 'Telegram user',
          body: 'Hello bot',
          externalMessageId: '42',
          rawPayload: payload,
        });
      });

      it('names the sender by name, then @username, never by the chat id', async () => {
        const named = await driver.parseWebhookPayload(
          {},
          {},
          {
            message: {
              message_id: 1,
              chat: { id: 77001 },
              from: {
                id: 77001,
                first_name: 'Sara',
                last_name: 'Ali',
                username: 'sara_a',
              },
              text: 'Hi',
            },
          },
        );
        expect(named?.senderName).toBe('Sara Ali');
        expect(named?.senderNameParts).toEqual({
          firstName: 'Sara',
          lastName: 'Ali',
        });

        const handle = await driver.parseWebhookPayload(
          {},
          {},
          {
            message: {
              message_id: 2,
              chat: { id: 77001 },
              from: { id: 77001, username: 'sara_a' },
              text: 'Hi',
            },
          },
        );
        expect(handle?.senderName).toBe('@sara_a');

        const anonymous = await driver.parseWebhookPayload(
          {},
          {},
          {
            message: {
              message_id: 3,
              chat: { id: 77001 },
              from: { id: 77001 },
              text: 'Hi',
            },
          },
        );
        expect(anonymous?.senderName).toBe('Telegram user');
        expect(anonymous?.senderIdentifier).toBe('77001');
      });

      it('returns null for empty or non-text message', async () => {
        const parsed = await driver.parseWebhookPayload(
          {},
          {},
          { message: {} },
        );
        expect(parsed).toBeNull();
      });

      it('ignores a message with neither words nor a file', async () => {
        const parsed = await driver.parseWebhookPayload(
          {},
          {},
          {
            message: { message_id: 7, chat: { id: 1001 }, location: {} },
          },
        );
        expect(parsed).toBeNull();
      });

      it('reads a photo, taking the largest of the sizes Telegram sends', async () => {
        const payload = {
          message: {
            message_id: 43,
            chat: { id: 1001 },
            photo: [
              { file_id: 'small', width: 90, height: 60 },
              { file_id: 'large', width: 1280, height: 853 },
            ],
          },
        };
        const parsed = await driver.parseWebhookPayload({}, {}, payload);
        const photo = { id: 'large', mimeType: 'image/jpeg' };
        expect(parsed).toEqual({
          senderIdentifier: '1001',
          senderName: 'Telegram user',
          body: '[Image]',
          externalMessageId: '43',
          rawPayload: payload,
          media: photo,
          files: [photo],
        });
      });

      it('reads a document and the words sent with it', async () => {
        const parsed = await driver.parseWebhookPayload(
          {},
          {},
          {
            message: {
              message_id: 44,
              chat: { id: 1001 },
              caption: 'Artwork for the shop sign',
              document: {
                file_id: 'doc-1',
                file_name: 'sign.pdf',
                mime_type: 'application/pdf',
              },
            },
          },
        );
        const doc = {
          id: 'doc-1',
          mimeType: 'application/pdf',
          filename: 'sign.pdf',
          caption: 'Artwork for the shop sign',
        };
        expect(parsed?.body).toBe('Artwork for the shop sign');
        expect(parsed?.media).toEqual(doc);
        expect(parsed?.files).toEqual([doc]);
      });

      it('names a document sent without words', async () => {
        const parsed = await driver.parseWebhookPayload(
          {},
          {},
          {
            message: {
              message_id: 45,
              chat: { id: 1001 },
              document: { file_id: 'doc-2', file_name: 'logo.cdr' },
            },
          },
        );
        expect(parsed?.body).toBe('[Document: logo.cdr]');
        expect(parsed?.files?.[0].mimeType).toBe('application/octet-stream');
      });

      it('ignores group voice notes and music as staff commands', async () => {
        for (const message of [
          { chat: { id: -88, type: 'group' }, voice: { file_id: 'group' } },
          { chat: { id: 88, type: 'private' }, audio: { file_id: 'music' } },
        ]) {
          const parsed = await driver.parseWebhookPayload({}, {}, { message });
          expect(parsed?.voiceId).toBeUndefined();
          expect(parsed?.files).toHaveLength(1);
        }
      });

      it('identifies private voice notes separately from documents', async () => {
        const parsed = await driver.parseWebhookPayload(
          {},
          {},
          {
            message: {
              message_id: 46,
              chat: { id: 1001, type: 'private' },
              voice: { file_id: 'voice-1', mime_type: 'audio/ogg' },
            },
          },
        );
        expect(parsed?.body).toBe('[Voice message]');
        expect(parsed?.voiceId).toBe('voice-1');
        expect(parsed?.media).toBeUndefined();
        expect(parsed?.files).toEqual([
          { id: 'voice-1', mimeType: 'audio/ogg' },
        ]);
      });
    });

    describe('downloadMedia', () => {
      it('resolves the file path, then downloads it with the bot token', async () => {
        const fetchMock = jest
          .fn()
          .mockResolvedValueOnce({
            json: async () => ({
              ok: true,
              result: { file_path: 'photos/file_7.jpg', file_size: 4 },
            }),
          })
          .mockResolvedValueOnce({
            ok: true,
            arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
          });
        global.fetch = fetchMock as any;

        const file = await driver.downloadMedia({ botToken: 'T' }, 'f/1', 100);

        expect(fetchMock).toHaveBeenNthCalledWith(
          1,
          'https://api.telegram.org/botT/getFile?file_id=f%2F1',
        );
        expect(fetchMock).toHaveBeenNthCalledWith(
          2,
          'https://api.telegram.org/file/botT/photos/file_7.jpg',
        );
        expect(file.buffer).toHaveLength(4);
        expect(file.mimeType).toBe('image/jpeg');
      });

      it('refuses a file over the limit before downloading it', async () => {
        const fetchMock = jest.fn().mockResolvedValueOnce({
          json: async () => ({
            ok: true,
            result: { file_path: 'documents/big.pdf', file_size: 500 },
          }),
        });
        global.fetch = fetchMock as any;
        await expect(
          driver.downloadMedia({ botToken: 'T' }, 'big', 100),
        ).rejects.toThrow('too large');
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      it('reports what Telegram said when it will not give the file', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: async () => ({ ok: false, description: 'file is too big' }),
        }) as any;
        await expect(
          driver.downloadMedia({ botToken: 'T' }, 'x', 100),
        ).rejects.toThrow('file is too big');
      });
    });

    describe('group chats', () => {
      it('marks a group, supergroup or channel as a shared chat, never a private one', async () => {
        const read = (chat: Record<string, unknown>) =>
          driver.parseWebhookPayload(
            {},
            {},
            { message: { chat, text: 'ABCD2345', message_id: 1 } },
          );
        expect((await read({ id: -88, type: 'group' }))?.sharedChat).toBe(true);
        expect(
          (await read({ id: -1001234, type: 'supergroup' }))?.sharedChat,
        ).toBe(true);
        expect((await read({ id: -1009, type: 'channel' }))?.sharedChat).toBe(
          true,
        );
        // No type given: Telegram's group ids are negative.
        expect((await read({ id: -77 }))?.sharedChat).toBe(true);
        expect(
          (await read({ id: 88, type: 'private' }))?.sharedChat,
        ).toBeUndefined();
      });
    });

    describe('verifyWebhook', () => {
      const ctx = { webhookSecret: 'channel-secret' };
      const header = (value: string) => ({
        'x-telegram-bot-api-secret-token': value,
      });

      it('accepts the channel’s own secret token', () => {
        expect(
          driver.verifyWebhook({}, header('channel-secret'), undefined, ctx),
        ).toBe('verified');
      });

      it('refuses a token that is not the channel’s', () => {
        expect(
          driver.verifyWebhook({}, header('channel-secreT'), undefined, ctx),
        ).toBe('invalid');
        expect(
          driver.verifyWebhook({}, header('x'), undefined, {
            webhookSecret: null,
          }),
        ).toBe('invalid');
      });

      it('calls a delivery without a token unsigned until the webhook is registered with one', () => {
        expect(driver.verifyWebhook({}, {}, undefined, ctx)).toBe('unsigned');
        expect(
          driver.verifyWebhook(
            { [TELEGRAM_SECRET_REGISTERED]: true },
            {},
            undefined,
            ctx,
          ),
        ).toBe('invalid');
      });
    });

    describe('registerWebhook', () => {
      it('registers the secret token Telegram sends back with each delivery', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue({ ok: true, result: true }),
        } as any);

        await driver.registerWebhook(
          { botToken: '12345:ABC' },
          'https://example.com/hook',
          'channel-secret',
        );

        expect(global.fetch).toHaveBeenCalledWith(
          'https://api.telegram.org/bot12345:ABC/setWebhook',
          expect.objectContaining({
            body: JSON.stringify({
              url: 'https://example.com/hook',
              secret_token: 'channel-secret',
            }),
          }),
        );
      });

      it('calls Telegram setWebhook with the given URL', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue({ ok: true, result: true }),
        } as any);

        const res = await driver.registerWebhook(
          { botToken: '12345:ABC' },
          'https://example.com/api/v1/webhooks/channels/TELEGRAM/org-1',
        );

        expect(res).toEqual({
          success: true,
          message: 'Telegram webhook registered',
        });
        expect(global.fetch).toHaveBeenCalledWith(
          'https://api.telegram.org/bot12345:ABC/setWebhook',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({
              url: 'https://example.com/api/v1/webhooks/channels/TELEGRAM/org-1',
            }),
          }),
        );
      });

      it('returns success false when Telegram rejects the URL', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue({
            ok: false,
            description: 'Bad webhook: HTTPS url must be provided',
          }),
        } as any);

        const res = await driver.registerWebhook(
          { botToken: '12345:ABC' },
          'http://not-https.example.com',
        );

        expect(res).toEqual({
          success: false,
          message: 'Bad webhook: HTTPS url must be provided',
        });
      });

      it('handles missing botToken gracefully', async () => {
        const res = await driver.registerWebhook(
          {},
          'https://example.com/hook',
        );
        expect(res.success).toBe(false);
        expect(res.message).toContain('Missing botToken');
      });

      it('handles fetch network error', async () => {
        global.fetch = jest.fn().mockRejectedValue(new Error('Network error'));
        const res = await driver.registerWebhook(
          { botToken: '123' },
          'https://example.com/hook',
        );
        expect(res).toEqual({ success: false, message: 'Network error' });
      });
    });
  });

  describe('MetaWhatsAppDriver', () => {
    let driver: MetaWhatsAppDriver;

    beforeEach(() => {
      driver = new MetaWhatsAppDriver();
    });

    describe('testConnection', () => {
      it('returns success true when phone ID is valid', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue({
            id: 'phone_123',
            display_phone_number: '+1234567890',
          }),
        } as any);

        const res = await driver.testConnection({
          phoneNumberId: 'phone_123',
          accessToken: 'token_abc',
        });
        expect(res).toEqual({
          success: true,
          message: 'Connected Meta WhatsApp Phone ID +1234567890',
        });
      });

      it('returns success false when API returns error', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue({
            error: { message: 'Invalid OAuth access token' },
          }),
        } as any);

        const res = await driver.testConnection({
          phoneNumberId: 'phone_123',
          accessToken: 'bad_token',
        });
        expect(res).toEqual({
          success: false,
          message: 'Invalid OAuth access token',
        });
      });

      it('handles missing credentials', async () => {
        const res = await driver.testConnection({});
        expect(res.success).toBe(false);
        expect(res.message).toContain('Missing phoneNumberId or accessToken');
      });
    });

    describe('sendMessage', () => {
      it('sends whatsapp message successfully', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue({
            messages: [{ id: 'wamid.HBgL...' }],
          }),
        } as any);

        const res = await driver.sendMessage(
          { phoneNumberId: 'phone_123', accessToken: 'token_abc' },
          { recipient: '+123456789', body: 'Hello WhatsApp' },
        );

        expect(res.externalId).toBe('wamid.HBgL...');
      });

      it('throws error when API returns error object', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          json: jest.fn().mockResolvedValue({
            error: { message: 'Recipient not opted in' },
          }),
        } as any);

        await expect(
          driver.sendMessage(
            { phoneNumberId: 'phone_123', accessToken: 'token_abc' },
            { recipient: '+123', body: 'Hi' },
          ),
        ).rejects.toThrow('Recipient not opted in');
      });
    });

    describe('parseWebhookPayload', () => {
      it('parses valid whatsapp webhook payload', async () => {
        const payload = {
          entry: [
            {
              changes: [
                {
                  value: {
                    messages: [
                      {
                        from: '15551234567',
                        id: 'wamid.999',
                        text: { body: 'Inbound message' },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        };

        const parsed = await driver.parseWebhookPayload({}, {}, payload);
        expect(parsed).toEqual({
          senderIdentifier: '15551234567',
          body: 'Inbound message',
          externalMessageId: 'wamid.999',
          rawPayload: payload,
        });
      });

      it('names the sender from their WhatsApp profile, not their number', async () => {
        const payload = {
          entry: [
            {
              changes: [
                {
                  value: {
                    contacts: [
                      {
                        wa_id: '15551234567',
                        profile: { name: 'Lina Haddad' },
                      },
                    ],
                    messages: [
                      {
                        from: '15551234567',
                        id: 'wamid.777',
                        text: { body: 'Price please?' },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        };

        const parsed = await driver.parseWebhookPayload({}, {}, payload);
        expect(parsed?.senderName).toBe('Lina Haddad');
        expect(parsed?.senderIdentifier).toBe('15551234567');
      });

      it('returns fallback text for media/non-text messages', async () => {
        const payload = {
          entry: [
            {
              changes: [
                {
                  value: {
                    messages: [
                      {
                        from: '15551234567',
                        id: 'wamid.888',
                        type: 'image',
                      },
                    ],
                  },
                },
              ],
            },
          ],
        };

        const parsed = await driver.parseWebhookPayload({}, {}, payload);
        expect(parsed?.body).toBe('[Media/Unsupported Content]');
      });

      it('returns null for empty payload structure', async () => {
        const parsed = await driver.parseWebhookPayload({}, {}, {});
        expect(parsed).toBeNull();
      });

      const whatsapp = (message: Record<string, unknown>) => ({
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [
                    { from: '15551234567', id: 'wamid.1', ...message },
                  ],
                },
              },
            ],
          },
        ],
      });

      it('lists a document both as the file to act on and as a file to keep', async () => {
        const parsed = await driver.parseWebhookPayload(
          {},
          {},
          whatsapp({
            type: 'document',
            document: {
              id: 'media-1',
              mime_type: 'application/pdf',
              filename: 'artwork.pdf',
            },
          }),
        );
        const doc = {
          id: 'media-1',
          mimeType: 'application/pdf',
          filename: 'artwork.pdf',
        };
        expect(parsed?.body).toBe('[Document: artwork.pdf]');
        expect(parsed?.media).toEqual(doc);
        expect(parsed?.files).toEqual([doc]);
      });

      it('recognizes WhatsApp voice notes separately from videos', async () => {
        const video = await driver.parseWebhookPayload(
          {},
          {},
          whatsapp({
            type: 'video',
            video: { id: 'media-2', mime_type: 'video/mp4' },
          }),
        );
        expect(video?.body).toBe('[Video]');
        expect(video?.media).toBeUndefined();
        expect(video?.files).toEqual([
          { id: 'media-2', mimeType: 'video/mp4' },
        ]);

        const voice = await driver.parseWebhookPayload(
          {},
          {},
          whatsapp({
            type: 'audio',
            audio: { id: 'media-3', mime_type: 'audio/ogg; codecs=opus' },
          }),
        );
        expect(voice?.body).toBe('[Voice message]');
        expect(voice?.voiceId).toBe('media-3');
        expect(voice?.files).toEqual([
          { id: 'media-3', mimeType: 'audio/ogg' },
        ]);
      });
    });

    describe('parseWebhookMessages', () => {
      it('returns every message of every entry and change, in order', async () => {
        const text = (id: string) => ({
          from: '971501234567',
          id,
          type: 'text',
          text: { body: id },
        });
        const body = {
          entry: [
            {
              changes: [
                { value: { messages: [text('m1'), text('m2')] } },
                { value: { statuses: [{ id: 'm0', status: 'read' }] } },
                { value: { messages: [text('m3')] } },
              ],
            },
            { changes: [{ value: { messages: [text('m4')] } }] },
          ],
        };

        const parsed = await driver.parseWebhookMessages({}, {}, body);

        expect(parsed.map((m) => m.externalMessageId)).toEqual([
          'm1',
          'm2',
          'm3',
          'm4',
        ]);
        expect(parsed.map((m) => m.body)).toEqual(['m1', 'm2', 'm3', 'm4']);
      });

      it('returns nothing for a delivery that only reports statuses', async () => {
        const body = {
          entry: [{ changes: [{ value: { statuses: [{ id: 'm0' }] } }] }],
        };
        expect(await driver.parseWebhookMessages({}, {}, body)).toEqual([]);
      });
    });

    describe('verifyWebhook', () => {
      const raw = Buffer.from('{"entry":[]}');
      const signature = (secret: string) =>
        `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
      const ctx = { webhookSecret: 'unused' };

      it('accepts a body signed with the channel’s app secret', () => {
        expect(
          driver.verifyWebhook(
            { appSecret: 'app-secret' },
            { 'x-hub-signature-256': signature('app-secret') },
            raw,
            ctx,
          ),
        ).toBe('verified');
      });

      it('falls back to the deployment’s app secret', () => {
        expect(
          driver.verifyWebhook(
            {},
            { 'x-hub-signature-256': signature('deploy-secret') },
            raw,
            { ...ctx, metaAppSecret: 'deploy-secret' },
          ),
        ).toBe('verified');
      });

      it('refuses a wrong, missing or bodiless signature once a secret is set', () => {
        const creds = { appSecret: 'app-secret' };
        expect(
          driver.verifyWebhook(
            creds,
            { 'x-hub-signature-256': signature('other') },
            raw,
            ctx,
          ),
        ).toBe('invalid');
        expect(driver.verifyWebhook(creds, {}, raw, ctx)).toBe('invalid');
        expect(
          driver.verifyWebhook(
            creds,
            { 'x-hub-signature-256': signature('app-secret') },
            undefined,
            ctx,
          ),
        ).toBe('invalid');
      });

      it('calls a delivery unsigned when no app secret is configured', () => {
        expect(
          driver.verifyWebhook(
            {},
            { 'x-hub-signature-256': signature('x') },
            raw,
            ctx,
          ),
        ).toBe('unsigned');
      });
    });
  });

  describe('EmailSmtpDriver', () => {
    let driver: EmailSmtpDriver;
    let mockTransporter: any;

    beforeEach(() => {
      driver = new EmailSmtpDriver();
      mockTransporter = {
        verify: jest.fn().mockResolvedValue(true),
        sendMail: jest.fn().mockResolvedValue({ messageId: '<msg123@smtp>' }),
      };
      (nodemailer.createTransport as jest.Mock).mockReturnValue(
        mockTransporter,
      );
    });

    describe('testConnection', () => {
      it('returns success true when verify passes', async () => {
        const res = await driver.testConnection({
          host: 'smtp.example.com',
          port: 587,
          user: 'user@example.com',
          pass: 'secret',
        });

        expect(res).toEqual({
          success: true,
          message: 'SMTP connection verified successfully',
        });
        expect(mockTransporter.verify).toHaveBeenCalled();
      });

      it('returns success false when missing host', async () => {
        const res = await driver.testConnection({});
        expect(res.success).toBe(false);
        expect(res.message).toContain('Missing SMTP host');
      });

      it('returns success false when verify fails', async () => {
        mockTransporter.verify.mockRejectedValue(
          new Error('Connection timeout'),
        );
        const res = await driver.testConnection({ host: 'smtp.example.com' });
        expect(res).toEqual({
          success: false,
          message: 'Connection timeout',
        });
      });
    });

    describe('sendMessage', () => {
      it('sends email successfully via SMTP', async () => {
        const res = await driver.sendMessage(
          { host: 'smtp.example.com', user: 'sender@example.com' },
          {
            recipient: 'dest@example.com',
            subject: 'Subject',
            body: 'Body content',
          },
        );

        expect(res.externalId).toBe('<msg123@smtp>');
        expect(mockTransporter.sendMail).toHaveBeenCalledWith({
          from: 'sender@example.com',
          to: 'dest@example.com',
          subject: 'Subject',
          text: 'Body content',
        });
      });

      it('throws error when missing host', async () => {
        await expect(
          driver.sendMessage({}, { recipient: 'dest@example.com', body: 'Hi' }),
        ).rejects.toThrow('Missing SMTP host');
      });
    });

    describe('parseWebhookPayload', () => {
      it('parses valid inbound SMTP webhook payload', async () => {
        const payload = {
          from: 'client@example.com',
          text: 'Email body test',
          'message-id': 'msg-001',
        };

        const parsed = await driver.parseWebhookPayload({}, {}, payload);
        expect(parsed).toEqual({
          senderIdentifier: 'client@example.com',
          body: 'Email body test',
          externalMessageId: 'msg-001',
          rawPayload: payload,
        });
      });

      it('returns null if sender missing', async () => {
        const parsed = await driver.parseWebhookPayload(
          {},
          {},
          { text: 'no sender' },
        );
        expect(parsed).toBeNull();
      });
    });
  });

  describe('EmailResendDriver', () => {
    let driver: EmailResendDriver;
    let mockResendInstance: any;

    beforeEach(() => {
      driver = new EmailResendDriver();
      mockResendInstance = {
        apiKeys: {
          list: jest.fn().mockResolvedValue({ data: [] }),
        },
        emails: {
          send: jest
            .fn()
            .mockResolvedValue({ data: { id: 'resend_123' }, error: null }),
        },
      };
      (Resend as unknown as jest.Mock).mockImplementation(
        () => mockResendInstance,
      );
    });

    describe('testConnection', () => {
      it('returns success true when API key is valid', async () => {
        const res = await driver.testConnection({ apiKey: 're_12345' });
        expect(res).toEqual({
          success: true,
          message: 'Resend API key verified successfully',
        });
      });

      it('returns success false when missing API key', async () => {
        const res = await driver.testConnection({});
        expect(res.success).toBe(false);
        expect(res.message).toContain('Missing Resend API key');
      });

      it('returns success false when API returns error', async () => {
        mockResendInstance.apiKeys.list.mockResolvedValue({
          error: { message: 'Invalid API key' },
        });
        const res = await driver.testConnection({ apiKey: 'bad_key' });
        expect(res).toEqual({
          success: false,
          message: 'Invalid API key',
        });
      });
    });

    describe('sendMessage', () => {
      it('sends email successfully via Resend', async () => {
        const res = await driver.sendMessage(
          { apiKey: 're_123', fromEmail: 'sales@example.com' },
          {
            recipient: 'lead@example.com',
            subject: 'Demo',
            body: 'Resend email body',
          },
        );

        expect(res.externalId).toBe('resend_123');
        expect(mockResendInstance.emails.send).toHaveBeenCalledWith({
          from: 'sales@example.com',
          to: 'lead@example.com',
          subject: 'Demo',
          text: 'Resend email body',
        });
      });

      it('throws error when resend.emails.send returns error', async () => {
        mockResendInstance.emails.send.mockResolvedValue({
          data: null,
          error: { message: 'Domain not verified' },
        });

        await expect(
          driver.sendMessage(
            { apiKey: 're_123' },
            { recipient: 'lead@example.com', body: 'Hello' },
          ),
        ).rejects.toThrow('Domain not verified');
      });

      it('throws error when missing API key', async () => {
        await expect(
          driver.sendMessage({}, { recipient: 'test@example.com', body: 'Hi' }),
        ).rejects.toThrow('Missing Resend API key');
      });
    });

    describe('parseWebhookPayload', () => {
      it('parses valid resend webhook payload', async () => {
        const payload = {
          type: 'email.received',
          data: {
            from: 'customer@domain.com',
            text: 'Incoming resend webhook body',
            email_id: 're_inbound_999',
          },
        };

        const parsed = await driver.parseWebhookPayload({}, {}, payload);
        expect(parsed).toEqual({
          senderIdentifier: 'customer@domain.com',
          body: 'Incoming resend webhook body',
          externalMessageId: 're_inbound_999',
          rawPayload: payload,
        });
      });

      it('returns null if no sender found', async () => {
        const parsed = await driver.parseWebhookPayload({}, {}, {});
        expect(parsed).toBeNull();
      });

      it('lists every attachment, each tied to its email', async () => {
        const parsed = await driver.parseWebhookPayload(
          {},
          {},
          {
            type: 'email.received',
            data: {
              from: 'customer@domain.com',
              subject: 'Artwork for the banner',
              email_id: 'email-1',
              attachments: [
                {
                  id: 'att-1',
                  filename: 'banner.pdf',
                  content_type: 'application/pdf',
                },
                {
                  id: 'att-2',
                  filename: 'logo.png',
                  content_type: 'image/png; name=logo.png',
                },
              ],
            },
          },
        );
        expect(parsed?.body).toBe('Artwork for the banner');
        // Nothing a chat command acts on: email is not a staff command channel.
        expect(parsed?.media).toBeUndefined();
        expect(parsed?.files).toEqual([
          {
            id: 'email-1/att-1',
            mimeType: 'application/pdf',
            filename: 'banner.pdf',
          },
          { id: 'email-1/att-2', mimeType: 'image/png', filename: 'logo.png' },
        ]);
      });
    });

    describe('downloadMedia', () => {
      const originalFetch = global.fetch;
      afterEach(() => {
        global.fetch = originalFetch;
      });

      it('asks Resend for a download link, then fetches it', async () => {
        const fetchMock = jest
          .fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              download_url: 'https://inbound-cdn.resend.com/x?signature=s',
              content_type: 'application/pdf',
              size: 4,
            }),
          })
          .mockResolvedValueOnce({
            ok: true,
            arrayBuffer: async () => new TextEncoder().encode('%PDF').buffer,
          });
        global.fetch = fetchMock as never;

        const file = await driver.downloadMedia(
          { apiKey: 're_123' },
          'email-1/att-1',
          100,
        );

        expect(fetchMock).toHaveBeenNthCalledWith(
          1,
          'https://api.resend.com/emails/receiving/email-1/attachments/att-1',
          { headers: { Authorization: 'Bearer re_123' } },
        );
        expect(fetchMock).toHaveBeenNthCalledWith(
          2,
          'https://inbound-cdn.resend.com/x?signature=s',
        );
        expect(file.mimeType).toBe('application/pdf');
        expect(file.buffer.toString()).toBe('%PDF');
      });

      it('refuses an attachment over the limit before downloading it', async () => {
        const fetchMock = jest.fn().mockResolvedValueOnce({
          ok: true,
          json: async () => ({ download_url: 'https://x', size: 500 }),
        });
        global.fetch = fetchMock as never;
        await expect(
          driver.downloadMedia({ apiKey: 're_123' }, 'email-1/att-1', 100),
        ).rejects.toThrow('too large');
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      it('refuses a reference that is not an email and an attachment', async () => {
        await expect(
          driver.downloadMedia({ apiKey: 're_123' }, 'att-1', 100),
        ).rejects.toThrow('Not a Resend attachment reference');
      });
    });
  });

  describe('MetaWhatsAppDriver media', () => {
    const driver = new MetaWhatsAppDriver();
    const payload = (message: Record<string, unknown>) => ({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [{ from: '971500000000', id: 'wamid.1', ...message }],
              },
            },
          ],
        },
      ],
    });

    it('reads a document as a file reference, keeping its caption apart', async () => {
      const parsed = await driver.parseWebhookPayload(
        {},
        {},
        payload({
          type: 'document',
          document: {
            id: 'media-9',
            mime_type: 'application/pdf',
            filename: 'INV-7781.pdf',
            caption: 'for PO 31',
          },
        }),
      );
      expect(parsed?.media).toEqual({
        id: 'media-9',
        mimeType: 'application/pdf',
        filename: 'INV-7781.pdf',
        caption: 'for PO 31',
      });
      expect(parsed?.body).toBe('for PO 31');
    });

    it('names a captionless photo in the inbox', async () => {
      const parsed = await driver.parseWebhookPayload(
        {},
        {},
        payload({
          type: 'image',
          image: { id: 'media-3', mime_type: 'image/jpeg; codecs=x' },
        }),
      );
      expect(parsed?.media).toEqual({ id: 'media-3', mimeType: 'image/jpeg' });
      expect(parsed?.body).toBe('[Image]');
    });

    it('downloads a file in two calls, with the token on both', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            url: 'https://lookaside.example/f',
            mime_type: 'application/pdf',
            file_size: 4,
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          headers: { get: () => null },
          arrayBuffer: async () => new TextEncoder().encode('%PDF').buffer,
        }) as never;

      const file = await driver.downloadMedia(
        { accessToken: 'tok' },
        'media-9',
        1000,
      );

      expect(file.mimeType).toBe('application/pdf');
      expect(file.buffer.toString()).toBe('%PDF');
      const calls = (global.fetch as jest.Mock).mock.calls;
      expect(calls[0][0]).toBe('https://graph.facebook.com/v19.0/media-9');
      expect(calls[1][0]).toBe('https://lookaside.example/f');
      for (const [, init] of calls)
        expect(init.headers.Authorization).toBe('Bearer tok');
    });

    it('refuses a file over the limit before downloading it', async () => {
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          url: 'https://lookaside.example/f',
          mime_type: 'application/pdf',
          file_size: 5000,
        }),
      }) as never;
      await expect(
        driver.downloadMedia({ accessToken: 'tok' }, 'media-9', 1000),
      ).rejects.toThrow('too large');
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('reply buttons', () => {
    const button = (id: string) => ({ id, label: id.toUpperCase() });
    const sent = async (
      driver: TelegramDriver | MetaWhatsAppDriver,
      payload: object,
    ) => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({ ok: true, result: {}, messages: [{ id: '1' }] }),
      });
      await driver.sendMessage(
        { botToken: 't', phoneNumberId: 'p', accessToken: 'a' },
        { recipient: '1', body: 'Q?', ...payload },
      );
      return JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    };

    it('Telegram: sends them under the message and reads a tap', async () => {
      const driver = new TelegramDriver();
      const body = await sent(driver, {
        buttons: [[button('a'), button('b')]],
      });
      expect(body.reply_markup).toEqual({
        inline_keyboard: [
          [
            { text: 'A', callback_data: 'a' },
            { text: 'B', callback_data: 'b' },
          ],
        ],
      });
      const tap = {
        update_id: 1,
        callback_query: {
          id: '77',
          from: { id: 5, first_name: 'Ahmed' },
          data: 'b',
          message: {
            chat: { id: 5, type: 'private' },
            reply_markup: body.reply_markup,
          },
        },
      };
      const parsed = await driver.parseWebhookPayload({}, {}, tap);
      expect(parsed).toMatchObject({
        senderIdentifier: '5',
        body: 'B',
        buttonId: 'b',
        externalMessageId: 'tap:77',
      });
      await driver.acknowledge({ botToken: 't' }, parsed!);
      expect(global.fetch).toHaveBeenLastCalledWith(
        'https://api.telegram.org/bott/answerCallbackQuery',
        expect.objectContaining({ body: '{"callback_query_id":"77"}' }),
      );
    });

    it('WhatsApp: sends up to three, else plain text, and reads a tap', async () => {
      const driver = new MetaWhatsAppDriver();
      const three = [[button('a'), button('b'), button('c')]];
      expect(await sent(driver, { buttons: three })).toMatchObject({
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: 'Q?' },
          action: {
            buttons: [
              { type: 'reply', reply: { id: 'a', title: 'A' } },
              { type: 'reply', reply: { id: 'b', title: 'B' } },
              { type: 'reply', reply: { id: 'c', title: 'C' } },
            ],
          },
        },
      });
      const four = [...three, [button('d')]];
      expect(await sent(driver, { buttons: four })).toMatchObject({
        type: 'text',
        text: { body: 'Q?' },
      });
      const [parsed] = await driver.parseWebhookMessages(
        {},
        {},
        {
          entry: [
            {
              changes: [
                {
                  value: {
                    messages: [
                      {
                        id: 'wamid.1',
                        from: '971500000000',
                        type: 'interactive',
                        interactive: {
                          type: 'button_reply',
                          button_reply: { id: 'b', title: 'B' },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      );
      expect(parsed).toMatchObject({ body: 'B', buttonId: 'b' });
    });
  });
});
