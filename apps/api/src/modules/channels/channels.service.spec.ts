import { createHmac } from 'crypto';
import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ChannelsService } from './channels.service';
import {
  ChannelConfig,
  ChannelProviderType,
  ChannelStatus,
} from './entities/channel-config.entity';
import {
  ChannelMessage,
  MessageDirection,
  MessageStatus,
} from './entities/channel-message.entity';
import { ChannelCryptoService } from './services/channel-crypto.service';
import { ChannelCommandService } from './services/channel-command.service';

const orgId = '11111111-1111-1111-1111-111111111111';
const actorId = '22222222-2222-2222-2222-222222222222';
const cryptoService = new ChannelCryptoService(
  'secret-key-32-characters-length!!',
);

/**
 * What Telegram sends once the webhook is registered with the channel's
 * secret token — every save registers it, so every delivery carries it.
 */
async function telegramHeaders(
  service: ChannelsService,
): Promise<Record<string, string>> {
  const config = await service.getConfigByProvider(
    orgId,
    ChannelProviderType.TELEGRAM,
  );
  return config?.webhookSecret
    ? { 'x-telegram-bot-api-secret-token': config.webhookSecret }
    : {};
}

function makeService(
  overrides: {
    configRepo?: any;
    messageRepo?: any;
    contactsService?: any;
    configService?: any;
    channelCommandService?: any;
    temporalService?: any;
    intentAgentConfigService?: any;
    tenantContext?: any;
    threads?: any;
    attachments?: any;
  } = {},
) {
  const configs: ChannelConfig[] = [];
  const messages: ChannelMessage[] = [];
  let messageSeq = 0;

  const configRepo = overrides.configRepo || {
    manager: { query: jest.fn().mockResolvedValue([]) },
    find: jest.fn().mockImplementation(async ({ where }) => {
      return configs.filter((c) => c.organizationId === where.organizationId);
    }),
    findOne: jest.fn().mockImplementation(async ({ where }) => {
      return (
        configs.find(
          (c) =>
            c.organizationId === where.organizationId &&
            c.provider === where.provider,
        ) || null
      );
    }),
    create: jest.fn().mockImplementation((dto) => ({
      id: 'config-uuid-123',
      createdAt: new Date(),
      updatedAt: new Date(),
      lastTestedAt: null,
      ...dto,
    })),
    save: jest.fn().mockImplementation(async (config) => {
      const idx = configs.findIndex(
        (c) =>
          c.organizationId === config.organizationId &&
          c.provider === config.provider,
      );
      if (idx >= 0) {
        configs[idx] = { ...configs[idx], ...config, updatedAt: new Date() };
        return configs[idx];
      }
      configs.push(config);
      return config;
    }),
  };

  const messageRepo = overrides.messageRepo || {
    find: jest.fn().mockImplementation(async ({ where }) => {
      return messages.filter((m) => {
        if (m.organizationId !== where.organizationId) return false;
        if (where.contactId && m.contactId !== where.contactId) return false;
        return true;
      });
    }),
    create: jest.fn().mockImplementation((dto) => ({
      id: `message-uuid-${++messageSeq}`,
      createdAt: new Date(),
      ...dto,
    })),
    // Mirrors the partial unique index on inbound external message ids.
    save: jest.fn().mockImplementation(async (msg) => {
      if (
        msg.externalMessageId &&
        messages.some(
          (m: any) =>
            m.organizationId === msg.organizationId &&
            m.provider === msg.provider &&
            m.sender === msg.sender &&
            m.externalMessageId === msg.externalMessageId,
        )
      ) {
        throw Object.assign(new Error('duplicate key value'), {
          code: '23505',
          constraint: 'uq_channel_messages_inbound_external_id',
        });
      }
      messages.push(msg);
      return msg;
    }),
    update: jest.fn().mockImplementation(async (criteria: any, patch: any) => {
      const id = typeof criteria === 'string' ? criteria : criteria.id;
      const row = messages.find((m) => m.id === id);
      if (row) Object.assign(row, patch);
      return { affected: row ? 1 : 0 };
    }),
    delete: jest.fn().mockImplementation(async (criteria: any) => {
      const id = typeof criteria === 'string' ? criteria : criteria.id;
      const idx = messages.findIndex((m) => m.id === id);
      if (idx >= 0) messages.splice(idx, 1);
      return { affected: idx >= 0 ? 1 : 0 };
    }),
    metadata: { tableName: 'channel_messages' },
    // Mirrors the one raw statement: jsonb_set of `files` on one message.
    query: jest.fn().mockImplementation(async (_sql: string, params: any[]) => {
      const row = messages.find((m) => m.id === params[1]);
      if (row) {
        row.metadata = { ...row.metadata, files: JSON.parse(params[0]) };
      }
    }),
  };

  const contactsService =
    overrides.contactsService ||
    ({
      findOrCreateForChannel: jest
        .fn()
        .mockImplementation(
          async (organizationId, senderIdentifier, provider) => ({
            id: 'contact-uuid-789',
            organizationId,
            firstName: senderIdentifier,
            lastName: '',
            phone: senderIdentifier.includes('@') ? null : senderIdentifier,
            email: senderIdentifier.includes('@') ? senderIdentifier : null,
            source: provider,
          }),
        ),
      // Mirrors ContactsService.toDto: `fullName` is a getter on the entity,
      // dropped by JSON serialization, so callers must map through this.
      toDto: jest.fn((contact: any) => ({
        id: contact.id,
        firstName: contact.firstName,
        lastName: contact.lastName,
        fullName: `${contact.firstName} ${contact.lastName}`.trim(),
        email: contact.email ?? null,
        phone: contact.phone ?? null,
      })),
    } as any);

  const configService =
    overrides.configService ||
    ({
      get: jest.fn((key: string) =>
        key === 'publicApiUrl' ? 'http://localhost:4000/api/v1' : undefined,
      ),
    } as any);

  const channelCommandService =
    overrides.channelCommandService ||
    ({
      handleInboundMessage: jest.fn().mockResolvedValue({ handled: false }),
      listAllIdentities: jest.fn().mockResolvedValue([]),
    } as any);

  const service = new ChannelsService(
    configRepo,
    messageRepo,
    cryptoService,
    contactsService,
    configService,
    channelCommandService,
    overrides.temporalService as any,
    overrides.intentAgentConfigService as any,
    overrides.tenantContext as any,
    overrides.threads,
    undefined,
    overrides.attachments,
  );
  return {
    service,
    configRepo,
    messageRepo,
    contactsService,
    configService,
    channelCommandService,
    configs,
    messages,
  };
}

describe('ChannelsService', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    // Default: any incidental Telegram registerWebhook call (fired on every
    // saveConfig for an enabled Telegram config) succeeds without hitting the
    // network. Tests that care about a specific fetch response set their own
    // mock afterwards, which overrides this.
    global.fetch = jest.fn().mockResolvedValue({
      json: async () => ({ ok: true, result: true }),
    } as any);
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe('getConfigs', () => {
    it('returns default unconfigured list for all 5 providers when empty', async () => {
      const { service } = makeService();
      const res = await service.getConfigs(orgId);
      expect(res).toHaveLength(5);
      expect(res.map((c) => c.provider)).toEqual([
        ChannelProviderType.WHATSAPP_META,
        ChannelProviderType.TELEGRAM,
        ChannelProviderType.EMAIL_SMTP,
        ChannelProviderType.EMAIL_RESEND,
        ChannelProviderType.SLACK,
      ]);
      expect(res[0].status).toBe(ChannelStatus.UNCONFIGURED);
    });

    it('returns masked credentials when config exists', async () => {
      const { service } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: '123456789:ABC-DEF1234ghIkl-zyx57W2v1u123ew11',
        botUsername: 'TestBot',
      });

      const res = await service.getConfigs(orgId);
      const telegramConfig = res.find(
        (c) => c.provider === ChannelProviderType.TELEGRAM,
      );
      expect(telegramConfig).toBeDefined();
      expect(telegramConfig.isEnabled).toBe(true);
      expect(telegramConfig.credentials.botToken).toContain('••••');
      expect(telegramConfig.credentials.botUsername).toBe('TestBot');
      // The secret Telegram echoes back is not shown to settings readers.
      expect(telegramConfig.webhookSecret).toBe('••••••••');
    });
  });

  describe('saveConfig', () => {
    it('encrypts credentials and generates webhookSecret', async () => {
      const { service, configs } = makeService();
      const res = await service.saveConfig(
        orgId,
        ChannelProviderType.EMAIL_RESEND,
        true,
        { apiKey: 're_123456789_abcdef', fromEmail: 'test@example.com' },
      );

      expect(res.provider).toBe(ChannelProviderType.EMAIL_RESEND);
      expect(res.webhookSecret).toBeDefined();
      expect(res.status).toBe(ChannelStatus.CONFIGURED);
      expect(configs[0].encryptedCredentials).not.toContain(
        're_123456789_abcdef',
      );
    });

    it('preserves existing decrypted credentials when updating with masked values', async () => {
      const { service } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'real-super-secret-token',
        botUsername: 'OldUsername',
      });

      const updated = await service.saveConfig(
        orgId,
        ChannelProviderType.TELEGRAM,
        true,
        {
          botToken: 'real••••ken',
          botUsername: 'NewUsername',
        },
      );

      expect(updated.credentials.botUsername).toBe('NewUsername');
      const dbConfig = await service.getConfigByProvider(
        orgId,
        ChannelProviderType.TELEGRAM,
      );
      const dec = cryptoService.decrypt(dbConfig!.encryptedCredentials!);
      expect(dec.botToken).toBe('real-super-secret-token');
      expect(dec.botUsername).toBe('NewUsername');
    });

    it('registers the Telegram webhook automatically using the configured public API URL', async () => {
      const { service } = makeService();

      const res = await service.saveConfig(
        orgId,
        ChannelProviderType.TELEGRAM,
        true,
        {
          botToken: '12345:ABC',
          botUsername: 'TestBot',
        },
      );

      expect(global.fetch).toHaveBeenCalledWith(
        'https://api.telegram.org/bot12345:ABC/setWebhook',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            url: `http://localhost:4000/api/v1/webhooks/channels/${ChannelProviderType.TELEGRAM}/${orgId}`,
            secret_token: res.webhookSecret,
          }),
        }),
      );
      expect(res.webhookSecret).toMatch(/^[0-9a-f]{32}$/);
      expect(res.webhookUrl).toBe(
        `http://localhost:4000/api/v1/webhooks/channels/${ChannelProviderType.TELEGRAM}/${orgId}`,
      );
      expect(res.webhookRegistration).toEqual({
        success: true,
        message: 'Telegram webhook registered',
      });
      expect(res.status).toBe(ChannelStatus.CONFIGURED);
    });

    it('marks the channel status as error when Telegram rejects the webhook URL', async () => {
      const { service } = makeService();
      global.fetch = jest.fn().mockResolvedValue({
        json: async () => ({ ok: false, description: 'Bad webhook' }),
      } as any);

      const res = await service.saveConfig(
        orgId,
        ChannelProviderType.TELEGRAM,
        true,
        {
          botToken: '12345:ABC',
          botUsername: 'TestBot',
        },
      );

      expect(res.status).toBe(ChannelStatus.ERROR);
      expect(res.webhookRegistration).toEqual({
        success: false,
        message: 'Bad webhook',
      });
    });

    it('does not attempt webhook registration for providers without one (e.g. Resend)', async () => {
      const { service } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.EMAIL_RESEND, true, {
        apiKey: 're_123456789_abcdef',
        fromEmail: 'test@example.com',
      });

      expect(global.fetch).not.toHaveBeenCalled();
    });
  });

  describe('testConnection', () => {
    it('throws NotFoundException if config is missing or unconfigured', async () => {
      const { service } = makeService();
      await expect(
        service.testConnection(orgId, ChannelProviderType.TELEGRAM),
      ).rejects.toThrow(NotFoundException);
    });

    it('calls driver testConnection and updates lastTestedAt and status', async () => {
      const { service } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'invalid-token',
        botUsername: 'TestBot',
      });

      global.fetch = jest.fn().mockResolvedValue({
        json: async () => ({ ok: false, description: 'Unauthorized' }),
      } as any);

      const res = await service.testConnection(
        orgId,
        ChannelProviderType.TELEGRAM,
      );
      expect(res.success).toBe(false);
      expect(res.status).toBe(ChannelStatus.ERROR);

      const dbConfig = await service.getConfigByProvider(
        orgId,
        ChannelProviderType.TELEGRAM,
      );
      expect(dbConfig?.status).toBe(ChannelStatus.ERROR);
      expect(dbConfig?.lastTestedAt).toBeDefined();
    });
  });

  describe('sendMessage', () => {
    it('throws BadRequestException if channel is not configured or disabled', async () => {
      const { service } = makeService();
      await expect(
        service.sendMessage(orgId, actorId, {
          provider: ChannelProviderType.TELEGRAM,
          recipient: '123456',
          body: 'Hello',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('sends message via driver and saves ChannelMessage as SENT', async () => {
      const { service, messages } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'test-token',
        botUsername: 'TestBot',
      });

      global.fetch = jest.fn().mockResolvedValue({
        json: async () => ({
          ok: true,
          result: { message_id: 888 },
        }),
      } as any);

      const msg = await service.sendMessage(orgId, actorId, {
        provider: ChannelProviderType.TELEGRAM,
        recipient: '12345678',
        body: 'Test Telegram message',
      });

      expect(msg.direction).toBe(MessageDirection.OUTBOUND);
      expect(msg.status).toBe(MessageStatus.SENT);
      expect(msg.metadata.externalId).toBe('888');
      expect(messages).toHaveLength(1);
    });

    it('saves message as FAILED when driver fails and rethrows', async () => {
      const { service, messages } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'test-token',
        botUsername: 'TestBot',
      });

      global.fetch = jest.fn().mockResolvedValue({
        json: async () => ({
          ok: false,
          description: 'Chat not found',
        }),
      } as any);

      await expect(
        service.sendMessage(orgId, actorId, {
          provider: ChannelProviderType.TELEGRAM,
          recipient: 'invalid-chat-id',
          body: 'Fail test',
        }),
      ).rejects.toThrow('Chat not found');

      expect(messages).toHaveLength(1);
      expect(messages[0].status).toBe(MessageStatus.FAILED);
      expect(messages[0].metadata.error).toBe('Chat not found');
    });
  });

  describe('getMessages', () => {
    it('returns message history for org and filters by contactId', async () => {
      const { service, messages } = makeService();
      messages.push(
        {
          id: '1',
          organizationId: orgId,
          contactId: 'contact-1',
          provider: ChannelProviderType.TELEGRAM,
          direction: MessageDirection.OUTBOUND,
          sender: actorId,
          recipient: '123',
          body: 'Msg 1',
          metadata: {},
          status: MessageStatus.SENT,
          createdAt: new Date(),
        } as ChannelMessage,
        {
          id: '2',
          organizationId: orgId,
          contactId: 'contact-2',
          provider: ChannelProviderType.EMAIL_RESEND,
          direction: MessageDirection.INBOUND,
          sender: 'user@test.com',
          recipient: 'crm@test.com',
          body: 'Msg 2',
          metadata: {},
          status: MessageStatus.RECEIVED,
          createdAt: new Date(),
        } as ChannelMessage,
      );

      const all = await service.getMessages(orgId);
      expect(all).toHaveLength(2);

      const filtered = await service.getMessages(orgId, {
        contactId: 'contact-1',
      });
      expect(filtered).toHaveLength(1);
      expect(filtered[0].id).toBe('1');
    });

    it('maps the embedded contact through toDto so fullName is a real value', async () => {
      const { service, messages, contactsService } = makeService();
      messages.push({
        id: '3',
        organizationId: orgId,
        contactId: 'contact-3',
        contact: { id: 'contact-3', firstName: '447700900000', lastName: '' },
        provider: ChannelProviderType.TELEGRAM,
        direction: MessageDirection.INBOUND,
        sender: '447700900000',
        recipient: orgId,
        body: 'Hi',
        metadata: {},
        status: MessageStatus.RECEIVED,
        createdAt: new Date(),
      } as unknown as ChannelMessage);

      const [result] = await service.getMessages(orgId, {
        contactId: 'contact-3',
      });

      expect(contactsService.toDto).toHaveBeenCalled();
      expect(result.contact).toEqual(
        expect.objectContaining({ fullName: '447700900000' }),
      );
    });

    it('enriches messages with linked staff user details when sender is a linked staff identity', async () => {
      const channelCommandService = {
        listAllIdentities: jest.fn().mockResolvedValue([
          {
            organizationId: orgId,
            provider: ChannelProviderType.TELEGRAM,
            identifier: '1489789983',
            userId: 'staff-user-1',
            user: {
              id: 'staff-user-1',
              firstName: 'Ada',
              lastName: 'Okonkwo',
              email: 'owner@northwind.test',
              role: 'owner',
            },
          },
        ]),
      };
      const { service, messages } = makeService({ channelCommandService });
      messages.push({
        id: 'msg-staff-1',
        organizationId: orgId,
        contactId: 'contact-staff-1',
        contact: { id: 'contact-staff-1', firstName: '1489789983', lastName: '' },
        provider: ChannelProviderType.TELEGRAM,
        direction: MessageDirection.INBOUND,
        sender: '1489789983',
        recipient: orgId,
        body: 'create a quote',
        metadata: {},
        status: MessageStatus.RECEIVED,
        createdAt: new Date(),
      } as unknown as ChannelMessage);

      const [result] = await service.getMessages(orgId);
      expect((result as any).staffUser).toEqual({
        id: 'staff-user-1',
        name: 'Ada Okonkwo',
        email: 'owner@northwind.test',
        role: 'owner',
      });
      expect(result.contact).toEqual(
        expect.objectContaining({
          fullName: 'Ada Okonkwo',
          isStaff: true,
        }),
      );
    });
  });

  describe('verifyMetaChallenge', () => {
    it('throws UnauthorizedException when config is not found', async () => {
      const { service } = makeService();
      await expect(
        service.verifyMetaChallenge(
          orgId,
          'subscribe',
          'token123',
          'challenge_str',
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('throws UnauthorizedException when mode is not subscribe', async () => {
      const { service } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.WHATSAPP_META, true, {
        verifyToken: 'my_verify_token',
      });
      await expect(
        service.verifyMetaChallenge(
          orgId,
          'unsubscribe',
          'my_verify_token',
          'challenge_str',
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('throws UnauthorizedException when token does not match', async () => {
      const { service } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.WHATSAPP_META, true, {
        verifyToken: 'my_verify_token',
      });
      await expect(
        service.verifyMetaChallenge(
          orgId,
          'subscribe',
          'wrong_token',
          'challenge_str',
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('returns challenge when token and mode are valid', async () => {
      const { service } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.WHATSAPP_META, true, {
        verifyToken: 'my_verify_token',
      });
      const result = await service.verifyMetaChallenge(
        orgId,
        'subscribe',
        'my_verify_token',
        'challenge_str',
      );
      expect(result).toBe('challenge_str');
    });
  });

  describe('processInboundWebhook', () => {
    it('returns { ignored: true } if channel config is missing or disabled', async () => {
      const { service } = makeService();
      const res = await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        { message: { text: 'hi', chat: { id: 123 } } },
      );
      expect(res).toEqual({ ignored: true });
    });

    it('returns { ignored: true } if driver returns null parsed message', async () => {
      const { service } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'token',
      });
      const res = await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        {},
      );
      expect(res).toEqual({ ignored: true });
    });

    it('auto-resolves contact and saves inbound message', async () => {
      const { service, messages, contactsService } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'token',
      });

      const body = {
        message: {
          text: 'Hello from telegram',
          chat: { id: '998877' },
          message_id: 12345,
        },
      };

      const res = await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        body,
      );

      expect(res.success).toBe(true);
      expect(res.messageId).toBeDefined();
      expect(contactsService.findOrCreateForChannel).toHaveBeenCalledWith(
        orgId,
        '998877',
        ChannelProviderType.TELEGRAM,
        'Telegram user',
        undefined,
      );

      expect(messages).toHaveLength(1);
      expect(messages[0].direction).toBe(MessageDirection.INBOUND);
      expect(messages[0].status).toBe(MessageStatus.RECEIVED);
      expect(messages[0].sender).toBe('998877');
      expect(messages[0].body).toBe('Hello from telegram');
      expect(messages[0].contactId).toBe('contact-uuid-789');
    });

    it('delivers a private voice note once to the command handler across retries', async () => {
      const channelCommandService = {
        handleInboundMessage: jest.fn().mockResolvedValue({ handled: true, userId: 'staff-user-1' }),
      };
      const { service, messages } = makeService({ channelCommandService });
      const channel = ChannelProviderType.TELEGRAM;
      await service.saveConfig(orgId, channel, true, { botToken: 'token' });
      const message = {
        voice: { file_id: 'note-1', mime_type: 'audio/ogg' },
        chat: { id: '998877', type: 'private' },
        message_id: 423,
      };
      await service.processInboundWebhook(orgId, channel, await telegramHeaders(service), { message });
      await service.processInboundWebhook(orgId, channel, await telegramHeaders(service), { message });
      expect(channelCommandService.handleInboundMessage).toHaveBeenCalledTimes(1);
      expect(channelCommandService.handleInboundMessage).toHaveBeenCalledWith(
        orgId, channel, '998877', '[Voice message]', { voiceId: 'note-1' },
        { signed: true, sharedChat: false },
      );
      expect(messages[0].metadata.staffUserId).toBe('staff-user-1');
    });

    it('keeps private staff requests, replies and provider echoes out of shared history', async () => {
      const channelCommandService = {
        privateInput: jest.fn().mockResolvedValue(true),
        handleInboundMessage: jest.fn().mockResolvedValue({
          handled: true, privateReply: true, userId: 'staff-1', reply: { body: 'Private Gmail data' },
        }),
      };
      const { service, messages } = makeService({ channelCommandService });
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, { botToken: 'test' });
      global.fetch = jest.fn().mockResolvedValue({
        json: async () => ({ ok: true, result: { message_id: 12, text: 'Private Gmail data' } }),
      } as any);
      await service.processInboundWebhook(orgId, ChannelProviderType.TELEGRAM, await telegramHeaders(service), {
        message: { message_id: 11, chat: {id: 42, type: 'private'}, text: 'Check Gmail from Secret' },
      });
      expect(JSON.stringify((global.fetch as jest.Mock).mock.calls)).toContain('Private Gmail data');
      expect(JSON.stringify(messages)).not.toContain('Private Gmail data');
      expect(JSON.stringify(messages)).not.toContain('Secret');
      expect(messages).toHaveLength(2);
    });

    it('records both inbound and outbound messages with contactId when a staff command handled the message', async () => {
      const channelCommandService = {
        handleInboundMessage: jest.fn().mockResolvedValue({
          handled: true,
          userId: 'staff-user-1',
          reply: { body: 'Approved.' },
        }),
      };
      const { service, contactsService, messages } = makeService({
        channelCommandService,
      });
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'token',
      });

      const res = await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        {
          message: {
            text: 'approve QT-2026-0004',
            chat: { id: '998877' },
            message_id: 1,
          },
        },
      );

      expect(res).toEqual({ success: true });
      expect(contactsService.findOrCreateForChannel).toHaveBeenCalledWith(
        orgId,
        '998877',
        ChannelProviderType.TELEGRAM,
        'Telegram user',
        undefined,
      );
      // Both inbound command and outbound reply are stored and linked to contact
      expect(messages).toHaveLength(2);
      expect(messages[0].direction).toBe(MessageDirection.INBOUND);
      expect(messages[0].body).toBe('approve QT-2026-0004');
      expect(messages[0].contactId).toBe('contact-uuid-789');

      expect(messages[1].direction).toBe(MessageDirection.OUTBOUND);
      expect(messages[1].body).toBe('Approved.');
      expect(messages[1].contactId).toBe('contact-uuid-789');
    });

    it('behaves exactly as before for an ordinary customer message, using the real ChannelCommandService', async () => {
      const emptyRepo = {
        findOne: jest.fn().mockResolvedValue(null),
        find: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation((dto: any) => dto),
        save: jest.fn().mockImplementation(async (e: any) => e),
      };
      const realChannelCommandService = new ChannelCommandService(
        emptyRepo as any,
        emptyRepo as any,
        emptyRepo as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      const { service, messages, contactsService } = makeService({
        channelCommandService: realChannelCommandService,
      });
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'token',
      });

      const res = await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        {
          message: {
            text: 'Hello from telegram',
            chat: { id: '998877' },
            message_id: 12345,
          },
        },
      );

      expect(res.success).toBe(true);
      expect(contactsService.findOrCreateForChannel).toHaveBeenCalledWith(
        orgId,
        '998877',
        ChannelProviderType.TELEGRAM,
        'Telegram user',
        undefined,
      );
      expect(messages).toHaveLength(1);
      expect(messages[0].direction).toBe(MessageDirection.INBOUND);
    });

    it('executes processInboundWebhook inside tenantContext.runWithTenant when tenantContext is provided', async () => {
      const mockTenantContext = {
        runWithTenant: jest
          .fn()
          .mockImplementation(async (_tenantId, fn) => fn()),
      };
      const { service } = makeService({ tenantContext: mockTenantContext });
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'token',
      });

      await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        {
          message: {
            text: 'Hello from telegram',
            chat: { id: '998877' },
            message_id: 12345,
          },
        },
      );

      expect(mockTenantContext.runWithTenant).toHaveBeenCalledWith(
        orgId,
        expect.any(Function),
      );
    });

    describe('provider redelivery (externalMessageId dedupe)', () => {
      const telegramUpdate = (text: string, messageId = 777) => ({
        message: { text, chat: { id: '998877' }, message_id: messageId },
      });
      const makeTemporal = () => {
        const start = jest.fn().mockResolvedValue({ workflowId: 'wf' });
        const signalWithStart = jest.fn().mockResolvedValue({});
        return {
          temporalService: {
            getClient: async () => ({ workflow: { start, signalWithStart } }),
          },
          start,
          signalWithStart,
        };
      };
      const intentAgentConfigService = {
        getEffective: jest.fn().mockResolvedValue({
          isEnabled: false,
          eligibleProviders: [],
        }),
      };

      it('stores the provider message id on its own column', async () => {
        const { service, messages } = makeService();
        await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
          botToken: 'token',
        });
        await service.processInboundWebhook(
          orgId,
          ChannelProviderType.TELEGRAM,
          await telegramHeaders(service),
          telegramUpdate('hello'),
        );
        expect((messages[0] as any).externalMessageId).toBe('777');
      });

      it('processes a redelivered customer message only once', async () => {
        const temporal = makeTemporal();
        const { service, messages } = makeService({
          temporalService: temporal.temporalService,
          intentAgentConfigService,
        });
        await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
          botToken: 'token',
        });

        const first = await service.processInboundWebhook(
          orgId,
          ChannelProviderType.TELEGRAM,
          await telegramHeaders(service),
          telegramUpdate('need a quote'),
        );
        const second = await service.processInboundWebhook(
          orgId,
          ChannelProviderType.TELEGRAM,
          await telegramHeaders(service),
          telegramUpdate('need a quote'),
        );

        expect(first.success).toBe(true);
        expect(second).toEqual(
          expect.objectContaining({ success: true, duplicate: true }),
        );
        expect(messages).toHaveLength(1);
        expect(temporal.start).toHaveBeenCalledTimes(1);
      });

      it('does not run a staff command twice when the webhook is redelivered', async () => {
        const channelCommandService = {
          handleInboundMessage: jest.fn().mockResolvedValue({
            handled: true,
            userId: 'staff-user-1',
            reply: { body: 'Approved.' },
          }),
        };
        const { service, messages } = makeService({ channelCommandService });
        await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
          botToken: 'token',
        });

        await service.processInboundWebhook(
          orgId,
          ChannelProviderType.TELEGRAM,
          await telegramHeaders(service),
          telegramUpdate('yes'),
        );
        const second = await service.processInboundWebhook(
          orgId,
          ChannelProviderType.TELEGRAM,
          await telegramHeaders(service),
          telegramUpdate('yes'),
        );

        expect(channelCommandService.handleInboundMessage).toHaveBeenCalledTimes(
          1,
        );
        expect(second).toEqual(expect.objectContaining({ duplicate: true }));
        // one inbound + one reply, not two of each
        expect(messages).toHaveLength(2);
        expect((messages[0] as any).metadata.staffUserId).toBe('staff-user-1');
      });

      it('releases the claim when the command fails so a retry can process it', async () => {
        const channelCommandService = {
          handleInboundMessage: jest
            .fn()
            .mockRejectedValueOnce(new Error('db blip'))
            .mockResolvedValueOnce({ handled: false }),
        };
        const { service, messages } = makeService({ channelCommandService });
        await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
          botToken: 'token',
        });

        await expect(
          service.processInboundWebhook(
            orgId,
            ChannelProviderType.TELEGRAM,
            await telegramHeaders(service),
            telegramUpdate('hi'),
          ),
        ).rejects.toThrow('db blip');
        const retry = await service.processInboundWebhook(
          orgId,
          ChannelProviderType.TELEGRAM,
          await telegramHeaders(service),
          telegramUpdate('hi'),
        );

        expect(retry.success).toBe(true);
        expect((retry as any).duplicate).toBeUndefined();
        expect(messages).toHaveLength(1);
      });

      it('derives the one-shot AI workflow id from the provider message, not a fresh row id', async () => {
        const a = makeTemporal();
        const b = makeTemporal();
        const svcA = makeService({
          temporalService: a.temporalService,
          intentAgentConfigService,
        }).service;
        const svcB = makeService({
          temporalService: b.temporalService,
          intentAgentConfigService,
        }).service;
        for (const svc of [svcA, svcB]) {
          await svc.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
            botToken: 'token',
          });
          await svc.processInboundWebhook(
            orgId,
            ChannelProviderType.TELEGRAM,
            await telegramHeaders(svc),
            telegramUpdate('need a quote', 4242),
          );
        }

        const idA = a.start.mock.calls[0][1].workflowId;
        const idB = b.start.mock.calls[0][1].workflowId;
        expect(idA).toBe(idB);
        expect(idA).not.toContain('message-uuid');
        expect(a.start.mock.calls[0][1].workflowIdReusePolicy).toBe(
          'REJECT_DUPLICATE',
        );
      });
    });

    describe('handover', () => {
      const inbound = (admit: boolean) => {
        const start = jest.fn().mockResolvedValue({ workflowId: 'wf' });
        const threads = { admitInbound: jest.fn().mockResolvedValue(admit) };
        const made = makeService({
          temporalService: {
            getClient: async () => ({
              workflow: { start, signalWithStart: jest.fn() },
            }),
          },
          intentAgentConfigService: {
            getEffective: jest
              .fn()
              .mockResolvedValue({ isEnabled: false, eligibleProviders: [] }),
          },
          threads,
        });
        return { ...made, start, threads };
      };
      const receive = async (service: ChannelsService) => {
        await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
          botToken: 'token',
        });
        await service.processInboundWebhook(
          orgId,
          ChannelProviderType.TELEGRAM,
          await telegramHeaders(service),
          { message: { text: 'hello', chat: { id: '998877' }, message_id: 1 } },
        );
      };

      it('keeps the AI off a conversation a person holds, but still stores the message', async () => {
        const { service, start, messages } = inbound(false);
        await receive(service);
        expect(start).not.toHaveBeenCalled();
        expect(messages).toHaveLength(1);
      });

      it('lets the AI work a conversation it still holds', async () => {
        const { service, start, threads } = inbound(true);
        await receive(service);
        expect(threads.admitInbound).toHaveBeenCalledWith(
          orgId,
          ChannelProviderType.TELEGRAM,
          expect.any(String),
        );
        expect(start).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('files sent with a message', () => {
    const originalFetch = global.fetch;
    afterEach(() => {
      global.fetch = originalFetch;
    });

    /** Telegram's two calls for one file: the path, then the bytes. */
    const telegramServes = (...files: (string | Error)[]) => {
      const mock = jest.fn();
      for (const file of files) {
        if (file instanceof Error) {
          mock.mockRejectedValueOnce(file);
          continue;
        }
        mock
          .mockResolvedValueOnce({
            json: async () => ({
              ok: true,
              result: { file_path: 'documents/f.bin', file_size: file.length },
            }),
          })
          .mockResolvedValueOnce({
            ok: true,
            arrayBuffer: async () => new TextEncoder().encode(file).buffer,
          });
      }
      global.fetch = mock as never;
      return mock;
    };

    const store = () => {
      let seq = 0;
      return {
        storeReceived: jest.fn(
          async (_org: string, _type: string, _id: string, file: any) => ({
            id: `att-${++seq}`,
            sizeBytes: file.buffer.length,
          }),
        ),
      };
    };

    const settle = async () => {
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    };

    const document = {
      message: {
        message_id: 501,
        chat: { id: '998877' },
        document: {
          file_id: 'tg-doc-1',
          file_name: 'sign-artwork.pdf',
          mime_type: 'application/pdf',
        },
      },
    };

    const enabled = async (overrides: Parameters<typeof makeService>[0]) => {
      const made = makeService(overrides);
      await made.service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'token',
      });
      return made;
    };

    it('copies a customer’s file into our store and records it on the message', async () => {
      const attachments = store();
      const { service, messages } = await enabled({ attachments });
      telegramServes('%PDF-artwork');

      const res = await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        document,
      );
      await settle();

      expect(attachments.storeReceived).toHaveBeenCalledWith(
        orgId,
        'CHANNEL_MESSAGE',
        res.messageId,
        expect.objectContaining({
          filename: 'sign-artwork.pdf',
          mimeType: 'application/pdf',
        }),
      );
      expect(messages[0].metadata.files).toEqual([
        {
          ref: 'tg-doc-1',
          mimeType: 'application/pdf',
          filename: 'sign-artwork.pdf',
          attachmentId: 'att-1',
          sizeBytes: 12,
        },
      ]);
    });

    it('shows the file in the inbox, saved and with its size', async () => {
      const attachments = store();
      const { service } = await enabled({ attachments });
      telegramServes('%PDF-artwork');
      await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        document,
      );
      await settle();

      const [message] = await service.getMessages(orgId);
      expect(message.files).toEqual([
        {
          filename: 'sign-artwork.pdf',
          mimeType: 'application/pdf',
          status: 'saved',
          attachmentId: 'att-1',
          sizeBytes: 12,
        },
      ]);
    });

    it('answers the provider without waiting for the download', async () => {
      const attachments = store();
      const { service, messages } = await enabled({ attachments });
      global.fetch = jest.fn(() => new Promise(() => undefined)) as never;

      const res = await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        document,
      );

      expect(res.success).toBe(true);
      // Until the copy lands the inbox is told the file is on its way.
      expect(messages[0].metadata.files).toEqual([
        {
          ref: 'tg-doc-1',
          mimeType: 'application/pdf',
          filename: 'sign-artwork.pdf',
        },
      ]);
      const [message] = await service.getMessages(orgId);
      expect(message.files?.[0].status).toBe('saving');
    });

    it('keeps the files that arrive when one of several cannot be fetched', async () => {
      const attachments = store();
      const { service, messages } = await enabled({ attachments });
      messages.push({
        id: 'm-1',
        organizationId: orgId,
        metadata: { externalId: 'x' },
      } as unknown as ChannelMessage);
      telegramServes('one', new Error('network down'), 'three');

      const kept = await service.keepFiles(
        orgId,
        ChannelProviderType.TELEGRAM,
        'm-1',
        [
          { id: 'a', mimeType: 'image/jpeg' },
          { id: 'b', mimeType: 'image/jpeg' },
          { id: 'c', mimeType: 'application/pdf', filename: 'spec.pdf' },
        ],
      );

      expect(kept.map((f) => f.attachmentId)).toEqual(['att-1', undefined, 'att-2']);
      expect(kept[1].error).toBe('network down');
      // A photo has no name of its own; it is numbered by its place.
      expect(kept.map((f) => f.filename)).toEqual([
        'photo-1.jpg',
        'photo-2.jpg',
        'spec.pdf',
      ]);
      // The rest of the metadata is left as it was.
      expect(messages[0].metadata).toEqual({ externalId: 'x', files: kept });
      const [message] = await service.getMessages(orgId);
      expect(message.files?.map((f) => f.status)).toEqual([
        'saved',
        'failed',
        'saved',
      ]);
    });

    it('trusts the message over the download for what kind of file it is', async () => {
      const attachments = store();
      const { service, messages } = await enabled({ attachments });
      messages.push({ id: 'm-1', organizationId: orgId, metadata: {} } as any);
      telegramServes('bytes', 'bytes');

      await service.keepFiles(orgId, ChannelProviderType.TELEGRAM, 'm-1', [
        { id: 'a', mimeType: 'application/pdf', filename: 'a.pdf' },
        { id: 'b', mimeType: 'application/octet-stream', filename: 'b.cdr' },
      ]);

      const types = attachments.storeReceived.mock.calls.map(
        (call) => call[3].mimeType,
      );
      // Telegram serves `documents/f.bin` as a plain download either way.
      expect(types).toEqual(['application/pdf', 'application/octet-stream']);
    });

    it('keeps a staff member’s file too, once their command has been handled', async () => {
      const attachments = store();
      const channelCommandService = {
        handleInboundMessage: jest
          .fn()
          .mockResolvedValue({ handled: true, userId: 'staff-user-1' }),
      };
      const { service, messages } = await enabled({
        attachments,
        channelCommandService,
      });
      telegramServes('%PDF-receipt');

      await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        document,
      );
      await settle();

      // The command got the file to act on, and nothing typed with it.
      expect(channelCommandService.handleInboundMessage).toHaveBeenCalledWith(
        orgId,
        ChannelProviderType.TELEGRAM,
        '998877',
        '',
        expect.objectContaining({ id: 'tg-doc-1' }),
        { signed: true, sharedChat: false },
      );
      expect(messages[0].metadata.staffUserId).toBe('staff-user-1');
      expect(messages[0].metadata.files[0].attachmentId).toBe('att-1');
    });

    it('stores nothing for a message whose command failed and was released', async () => {
      const attachments = store();
      const channelCommandService = {
        handleInboundMessage: jest.fn().mockRejectedValue(new Error('boom')),
      };
      const { service, messages } = await enabled({
        attachments,
        channelCommandService,
      });
      const fetchMock = telegramServes('%PDF');

      await expect(
        service.processInboundWebhook(
          orgId,
          ChannelProviderType.TELEGRAM,
          await telegramHeaders(service),
          document,
        ),
      ).rejects.toThrow('boom');
      await settle();

      expect(messages).toHaveLength(0);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(attachments.storeReceived).not.toHaveBeenCalled();
    });

    it('does not download a redelivered message’s files a second time', async () => {
      const attachments = store();
      const { service } = await enabled({ attachments });
      telegramServes('%PDF-artwork', '%PDF-artwork');

      await service.processInboundWebhook(orgId, ChannelProviderType.TELEGRAM, await telegramHeaders(service), document);
      const again = await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        document,
      );
      await settle();

      expect(again.duplicate).toBe(true);
      expect(attachments.storeReceived).toHaveBeenCalledTimes(1);
    });
  });

  describe('webhook signatures', () => {
    const appSecret = 'meta-app-secret';
    const waBody = (ids: string[][]) => ({
      object: 'whatsapp_business_account',
      entry: ids.map((perChange, e) => ({
        id: `waba-${e}`,
        changes: [
          {
            field: 'messages',
            value: {
              messages: perChange.map((id) => ({
                from: '971501234567',
                id,
                type: 'text',
                text: { body: `message ${id}` },
              })),
            },
          },
        ],
      })),
    });
    const signedRequest = (body: unknown, secret = appSecret) => {
      const raw = Buffer.from(JSON.stringify(body));
      const sig = createHmac('sha256', secret).update(raw).digest('hex');
      return { headers: { 'x-hub-signature-256': `sha256=${sig}` }, raw };
    };
    const whatsApp = async (
      creds: Record<string, string> = {},
      overrides: Parameters<typeof makeService>[0] = {},
    ) => {
      const made = makeService(overrides);
      await made.service.saveConfig(
        orgId,
        ChannelProviderType.WHATSAPP_META,
        true,
        {
          phoneNumberId: '1',
          accessToken: 'token',
          verifyToken: 'verify',
          ...creds,
        },
      );
      return made;
    };

    it('takes a WhatsApp delivery signed with the channel’s app secret as signed', async () => {
      const { service, channelCommandService, messages } = await whatsApp({
        appSecret,
      });
      const body = waBody([['wamid.1']]);
      const { headers, raw } = signedRequest(body);

      const res = await service.processInboundWebhook(
        orgId,
        ChannelProviderType.WHATSAPP_META,
        headers,
        body,
        raw,
      );

      expect(res.success).toBe(true);
      expect(messages).toHaveLength(1);
      expect(channelCommandService.handleInboundMessage).toHaveBeenCalledWith(
        orgId,
        ChannelProviderType.WHATSAPP_META,
        '971501234567',
        'message wamid.1',
        undefined,
        { signed: true, sharedChat: false },
      );
    });

    it('checks WhatsApp against META_APP_SECRET when the channel stores none', async () => {
      const configService = {
        get: jest.fn((key: string) =>
          key === 'metaAppSecret' ? appSecret : 'http://localhost:4000/api/v1',
        ),
      };
      const { service, channelCommandService } = await whatsApp(
        {},
        { configService },
      );
      const body = waBody([['wamid.1']]);
      const { headers, raw } = signedRequest(body);

      await service.processInboundWebhook(
        orgId,
        ChannelProviderType.WHATSAPP_META,
        headers,
        body,
        raw,
      );
      await expect(
        service.processInboundWebhook(
          orgId,
          ChannelProviderType.WHATSAPP_META,
          {},
          body,
          raw,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(
        channelCommandService.handleInboundMessage.mock.calls[0][5],
      ).toEqual({ signed: true, sharedChat: false });
    });

    it.each([
      ['a wrong signature', signedRequest({}, 'someone-else').headers],
      ['no signature', {}],
    ])(
      'refuses a WhatsApp delivery with %s once a secret is set, before storing anything',
      async (_label, headers) => {
        const { service, channelCommandService, messages, contactsService } =
          await whatsApp({ appSecret });
        const body = waBody([['wamid.1']]);

        await expect(
          service.processInboundWebhook(
            orgId,
            ChannelProviderType.WHATSAPP_META,
            headers,
            body,
            Buffer.from(JSON.stringify(body)),
          ),
        ).rejects.toThrow(UnauthorizedException);
        expect(messages).toHaveLength(0);
        expect(contactsService.findOrCreateForChannel).not.toHaveBeenCalled();
        expect(channelCommandService.handleInboundMessage).not.toHaveBeenCalled();
      },
    );

    it('still takes a customer’s WhatsApp message with no secret set, but marks it unsigned for the staff path', async () => {
      const { service, channelCommandService, messages } = await whatsApp();
      const body = waBody([['wamid.1']]);

      const res = await service.processInboundWebhook(
        orgId,
        ChannelProviderType.WHATSAPP_META,
        {},
        body,
        Buffer.from(JSON.stringify(body)),
      );

      expect(res.success).toBe(true);
      expect(messages).toHaveLength(1);
      expect(
        channelCommandService.handleInboundMessage.mock.calls[0][5],
      ).toEqual({ signed: false, sharedChat: false });
    });

    it('refuses a Telegram delivery whose secret token is wrong', async () => {
      const { service, messages } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'token',
      });

      await expect(
        service.processInboundWebhook(
          orgId,
          ChannelProviderType.TELEGRAM,
          { 'x-telegram-bot-api-secret-token': 'not-the-secret' },
          { message: { text: 'hi', chat: { id: 42 }, message_id: 1 } },
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(messages).toHaveLength(0);
    });

    it('refuses a Telegram delivery without the token once the webhook was registered with it', async () => {
      const { service, messages } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'token',
      });

      await expect(
        service.processInboundWebhook(
          orgId,
          ChannelProviderType.TELEGRAM,
          {},
          { message: { text: 'hi', chat: { id: 42 }, message_id: 1 } },
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(messages).toHaveLength(0);
    });

    it('keeps the registered flag out of the admin’s hands', async () => {
      const { service, configs } = makeService();
      global.fetch = jest.fn().mockResolvedValue({
        json: async () => ({ ok: false, description: 'Bad webhook' }),
      } as any);
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'token',
        webhookSecretTokenRegistered: true,
      } as any);

      const stored = cryptoService.decrypt(configs[0].encryptedCredentials!);
      expect(stored.webhookSecretTokenRegistered).toBeUndefined();
    });

    it('takes a Telegram customer from a channel registered before the token, as unsigned', async () => {
      const { service, channelCommandService, messages } = makeService();
      // Telegram refused the registration, so it is not sending the token.
      global.fetch = jest.fn().mockResolvedValue({
        json: async () => ({ ok: false, description: 'Bad webhook' }),
      } as any);
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'token',
      });

      const res = await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        {},
        { message: { text: 'hi', chat: { id: 42 }, message_id: 1 } },
      );

      expect(res.success).toBe(true);
      expect(messages).toHaveLength(1);
      expect(
        channelCommandService.handleInboundMessage.mock.calls[0][5],
      ).toEqual({ signed: false, sharedChat: false });
    });

    it('tells the command layer a Telegram group is a shared chat', async () => {
      const { service, channelCommandService } = makeService();
      await service.saveConfig(orgId, ChannelProviderType.TELEGRAM, true, {
        botToken: 'token',
      });

      await service.processInboundWebhook(
        orgId,
        ChannelProviderType.TELEGRAM,
        await telegramHeaders(service),
        {
          message: {
            text: 'ABCD2345',
            chat: { id: -1001234, type: 'supergroup' },
            from: { id: 7, first_name: 'Sam' },
            message_id: 1,
          },
        },
      );

      expect(
        channelCommandService.handleInboundMessage.mock.calls[0][5],
      ).toEqual({ signed: true, sharedChat: true });
    });

    it('handles every message in a batched WhatsApp delivery, each deduplicated on its own id', async () => {
      const { service, messages } = await whatsApp({ appSecret });
      const body = waBody([['wamid.1', 'wamid.2'], ['wamid.3']]);
      const { headers, raw } = signedRequest(body);

      await service.processInboundWebhook(
        orgId,
        ChannelProviderType.WHATSAPP_META,
        headers,
        body,
        raw,
      );
      expect(messages.map((m) => m.externalMessageId)).toEqual([
        'wamid.1',
        'wamid.2',
        'wamid.3',
      ]);

      // Meta redelivers the whole batch with one more message in it.
      const again = waBody([['wamid.1', 'wamid.2'], ['wamid.3', 'wamid.4']]);
      const signedAgain = signedRequest(again);
      await service.processInboundWebhook(
        orgId,
        ChannelProviderType.WHATSAPP_META,
        signedAgain.headers,
        again,
        signedAgain.raw,
      );
      expect(messages.map((m) => m.externalMessageId)).toEqual([
        'wamid.1',
        'wamid.2',
        'wamid.3',
        'wamid.4',
      ]);
    });
  });
});
