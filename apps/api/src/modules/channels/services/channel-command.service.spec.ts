import { QuoteStatus } from '../../quotes/entities/quote.entity';
import { AiNotConfiguredException } from '../../ai/interfaces/ai-provider.interface';
import { CHANNEL_SKILLS, PERMISSIONS } from '@saas/shared';
import {
  parsePlainQuoteCommand,
  UNSIGNED_STAFF_NOTICE,
} from './channel-command.service';

import {
  makeService,
  linkedIdentity,
  orgId,
  userId,
  provider,
  senderIdentifier,
  send,
} from '../../../../test/support/channel-command.harness';

const openQuote = {
  id: 'quote-1',
  quoteNumber: 'QT-2026-0004',
  customerName: 'Acme Ltd',
  totalAmount: 1000,
  currency: 'USD',
  status: QuoteStatus.AWAITING_APPROVAL,
};

const papertree = {
  id: 'sup-1',
  companyName: 'Papertree Ltd',
  currency: 'GBP',
  leadTimeDays: 3,
};

const boardSra2 = {
  id: 'mat-1',
  name: '350gsm board SRA2',
  sku: 'BRD-350-SRA2',
  uom: 'SHEET',
};
const boardB1 = {
  id: 'mat-2',
  name: '350gsm board B1',
  sku: 'BRD-350-B1',
  uom: 'SHEET',
};

describe('ChannelCommandService', () => {
  describe('deliveries that cannot act as staff', () => {
    const liveCode = () => ({
      id: 'code-1',
      organizationId: orgId,
      userId,
      code: 'ABCD2345',
      consumedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    it('takes no command or approval from a linked number on an unsigned webhook', async () => {
      const prompt = {
        id: 'conv-approval',
        organizationId: orgId,
        provider,
        senderIdentifier,
        userId,
        skillName: CHANNEL_SKILLS.QUOTE_APPROVE,
        slots: {
          _approval: { requestId: 'r1', itemType: 'QUOTE', itemId: 'q9' },
        },
        status: 'AWAITING_CONFIRM',
        createdAt: Date.now() - 1000,
        expiresAt: new Date(Date.now() + 60_000),
      };
      const approvalReplies = { handle: jest.fn() };
      const { service, aiService, conversations } = makeService({
        identities: [linkedIdentity],
        quotes: [openQuote],
        conversations: [prompt],
        approvalReplies,
      });

      const result = await service.handleInboundMessage(
        orgId,
        provider,
        senderIdentifier,
        'YES',
        undefined,
        { signed: false },
      );

      expect(result).toEqual({
        handled: true,
        userId,
        reply: { body: UNSIGNED_STAFF_NOTICE },
      });
      expect(approvalReplies.handle).not.toHaveBeenCalled();
      expect(aiService.generateStructured).not.toHaveBeenCalled();
      expect(conversations[0].status).toBe('AWAITING_CONFIRM');
    });

    it('does not consume a link code sent on an unsigned webhook', async () => {
      const { service, identities, linkCodes } = makeService({
        linkCodes: [liveCode()],
      });

      const result = await service.handleInboundMessage(
        orgId,
        provider,
        senderIdentifier,
        'ABCD2345',
        undefined,
        { signed: false },
      );

      expect(result.reply?.body).toBe(UNSIGNED_STAFF_NOTICE);
      expect(identities).toHaveLength(0);
      expect(linkCodes[0].consumedAt).toBeNull();
    });

    it('treats anyone else on an unsigned webhook as a customer', async () => {
      const { service } = makeService();
      const result = await service.handleInboundMessage(
        orgId,
        provider,
        senderIdentifier,
        'hello',
        undefined,
        { signed: false },
      );
      expect(result).toEqual({ handled: false });
    });

    it('never links a group chat, and never takes a command from one', async () => {
      const { service, identities, linkCodes, aiService } = makeService({
        identities: [{ ...linkedIdentity, identifier: '-1001234' }],
        linkCodes: [liveCode()],
      });

      const linking = await service.handleInboundMessage(
        orgId,
        provider,
        '-1001234',
        'ABCD2345',
        undefined,
        { signed: true, sharedChat: true },
      );
      const command = await service.handleInboundMessage(
        orgId,
        provider,
        '-1001234',
        'approve QT-2026-0004',
        undefined,
        { signed: true, sharedChat: true },
      );

      expect(linking).toEqual({ handled: false });
      expect(command).toEqual({ handled: false });
      expect(linkCodes[0].consumedAt).toBeNull();
      expect(identities).toHaveLength(1);
      expect(aiService.generateStructured).not.toHaveBeenCalled();
    });
  });

  describe('linking codes', () => {
    it('links a valid unexpired code and consumes it', async () => {
      const { service, identities, linkCodes } = makeService({
        linkCodes: [
          {
            id: 'code-1',
            organizationId: orgId,
            userId,
            code: 'ABCD2345',
            consumedAt: null,
            expiresAt: new Date(Date.now() + 60_000),
          },
        ],
      });

      const result = await send(service, 'ABCD2345');

      expect(result.handled).toBe(true);
      expect(result.userId).toBe(userId);
      expect(identities).toHaveLength(1);
      expect(linkCodes[0].consumedAt).not.toBeNull();
    });

    it('is case-insensitive when matching a code', async () => {
      const { service, identities } = makeService({
        linkCodes: [
          {
            id: 'code-1',
            organizationId: orgId,
            userId,
            code: 'ABCD2345',
            consumedAt: null,
            expiresAt: new Date(Date.now() + 60_000),
          },
        ],
      });

      await send(service, 'abcd2345');
      expect(identities).toHaveLength(1);
    });

    it('rejects an expired code and falls through as unhandled', async () => {
      const { service, identities } = makeService({
        linkCodes: [
          {
            id: 'code-1',
            organizationId: orgId,
            userId,
            code: 'ABCD2345',
            consumedAt: null,
            expiresAt: new Date(Date.now() - 1),
          },
        ],
      });

      const result = await send(service, 'ABCD2345');
      expect(result.handled).toBe(false);
      expect(identities).toHaveLength(0);
    });

    it('rejects an already-consumed code', async () => {
      const { service, identities } = makeService({
        linkCodes: [
          {
            id: 'code-1',
            organizationId: orgId,
            userId,
            code: 'ABCD2345',
            consumedAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
          },
        ],
      });

      const result = await send(service, 'ABCD2345');
      expect(result.handled).toBe(false);
      expect(identities).toHaveLength(0);
    });

    it('consumes a code exactly once when it arrives twice concurrently', async () => {
      const { service, identities, linkCodes } = makeService({
        linkCodes: [
          {
            id: 'code-1',
            organizationId: orgId,
            userId,
            code: 'ABCD2345',
            consumedAt: null,
            expiresAt: new Date(Date.now() + 60_000),
          },
        ],
      });

      const results = await Promise.allSettled([
        send(service, 'ABCD2345'),
        send(service, 'ABCD2345'),
      ]);

      const linkedReplies = results.filter(
        (r) =>
          r.status === 'fulfilled' &&
          r.value.reply?.body.includes('now linked'),
      );
      expect(linkedReplies).toHaveLength(1);
      expect(identities).toHaveLength(1);
      expect(linkCodes[0].consumedAt).not.toBeNull();
    });
  });

  describe('unlinked sender', () => {
    it('returns handled: false and reveals nothing', async () => {
      const { service, aiService } = makeService();
      const result = await send(service, 'approve QT-2026-0004');

      expect(result.handled).toBe(false);
      expect(result.reply).toBeUndefined();
      // Never spends a model call on someone we do not recognise.
      expect(aiService.generateStructured).not.toHaveBeenCalled();
    });
  });

  describe('routing', () => {
    it('routes an approval to the quote skill and proposes it', async () => {
      const { service, conversations } = makeService({
        identities: [linkedIdentity],
        quotes: [openQuote],
        aiResponses: [
          { skill: CHANNEL_SKILLS.QUOTE_APPROVE, confidence: 0.95 },
          { action: 'APPROVE', quoteNumber: 'QT-2026-0004' },
        ],
      });

      const result = await send(service, 'approve QT-2026-0004');

      expect(result.reply?.body).toContain('QT-2026-0004');
      expect(result.reply?.body).toContain('Reply YES');
      expect(conversations[0].status).toBe('AWAITING_CONFIRM');
      expect(conversations[0].skillName).toBe(CHANNEL_SKILLS.QUOTE_APPROVE);
    });

    it('treats anything but YES or NO to an approval notice as a new command', async () => {
      const prompt = {
        id: 'conv-approval',
        organizationId: orgId,
        provider,
        senderIdentifier,
        userId,
        skillName: CHANNEL_SKILLS.QUOTE_APPROVE,
        slots: {
          _approval: { requestId: 'r1', itemType: 'QUOTE', itemId: 'q9' },
        },
        status: 'AWAITING_CONFIRM',
        createdAt: Date.now() - 1000,
        expiresAt: new Date(Date.now() + 60_000),
      };
      const approvalReplies = { handle: jest.fn() };
      const { service, conversations } = makeService({
        identities: [linkedIdentity],
        quotes: [openQuote],
        conversations: [prompt],
        approvalReplies,
        aiResponses: [
          { skill: CHANNEL_SKILLS.QUOTE_APPROVE, confidence: 0.95 },
          { action: 'APPROVE', quoteNumber: 'QT-2026-0004' },
        ],
      });

      const result = await send(service, 'approve QT-2026-0004');

      expect(approvalReplies.handle).not.toHaveBeenCalled();
      expect(prompt.status).toBe('EXPIRED');
      expect(result.reply?.body).toContain('QT-2026-0004');
      expect(conversations.at(-1).status).toBe('AWAITING_CONFIRM');
    });

    it('treats anything but YES or NO to a staff notice as a new command', async () => {
      const prompt = {
        id: 'conv-notice',
        organizationId: orgId,
        provider,
        senderIdentifier,
        userId,
        skillName: CHANNEL_SKILLS.CHASER_SEND,
        slots: {
          _resolved: { chaserId: 'c1', toEmail: 'ap@client.ae', subject: 'Reminder' },
          _notice: true,
        },
        status: 'AWAITING_CONFIRM',
        createdAt: Date.now() - 1000,
        expiresAt: new Date(Date.now() + 60_000),
      };
      const { service, conversations } = makeService({
        identities: [linkedIdentity],
        quotes: [openQuote],
        conversations: [prompt],
        aiResponses: [
          { skill: CHANNEL_SKILLS.QUOTE_APPROVE, confidence: 0.95 },
          { action: 'APPROVE', quoteNumber: 'QT-2026-0004' },
        ],
      });

      const result = await send(service, 'approve QT-2026-0004');

      // The follow-up is left unsent; the message is read as what it says.
      expect(prompt.status).toBe('EXPIRED');
      expect(result.reply?.body).toContain('QT-2026-0004');
      expect(conversations.at(-1).skillName).toBe(CHANNEL_SKILLS.QUOTE_APPROVE);
    });

    it('asks for clarification rather than acting on a low-confidence route', async () => {
      const { service, conversations } = makeService({
        identities: [linkedIdentity],
        quotes: [openQuote],
        aiResponses: [{ skill: CHANNEL_SKILLS.QUOTE_APPROVE, confidence: 0.3 }],
      });

      const result = await send(service, 'something vague');

      expect(result.reply?.body).toContain("I'm not sure");
      expect(conversations).toHaveLength(0);
    });

    it('offers help when the message is not a command at all', async () => {
      const { service } = makeService({
        identities: [linkedIdentity],
        aiResponses: [{ skill: null, confidence: 0.99 }],
      });

      const result = await send(service, 'morning!');
      expect(result.reply?.body).toContain('I can help with');
    });

    it('degrades to the commands that still work when the AI is not configured', async () => {
      const { service } = makeService({
        identities: [linkedIdentity],
        aiError: new AiNotConfiguredException('nope'),
      });

      const result = await send(service, 'approve the Acme quote and send it');
      const body = result.reply?.body ?? '';
      expect(body).toContain('isn’t available');
      expect(body).toContain('approve <quote number>');
      expect(body).toContain('reject <quote number>');
      // No made-up quote number for people to copy.
      expect(body).not.toMatch(/QT-\d{4}-\d+/);
    });

    it('leaves quote commands out of the fallback for someone who cannot approve', async () => {
      const { service } = makeService({
        identities: [linkedIdentity],
        permissions: [PERMISSIONS.PURCHASE_ORDER_CREATE],
        aiError: new AiNotConfiguredException('nope'),
      });

      const result = await send(service, 'order some board');
      expect(result.reply?.body).not.toContain('approve <quote number>');
    });

    it('approves "approve <number>" without the AI, with the usual YES', async () => {
      const { service, conversations, aiService, quotesService } = makeService({
        identities: [linkedIdentity],
        quotes: [openQuote],
        aiError: new AiNotConfiguredException('nope'),
      });

      const proposed = await send(service, 'approve QT-2026-0004');
      expect(proposed.reply?.body).toContain('Approve quote QT-2026-0004');
      expect(proposed.reply?.body).toContain('Reply YES');
      expect(conversations[0].status).toBe('AWAITING_CONFIRM');
      expect(aiService.generateStructured).not.toHaveBeenCalled();

      const done = await send(service, 'YES');
      expect(done.reply?.body).toContain('Approved quote QT-2026-0004');
      expect(quotesService.sendSignal).toHaveBeenCalledWith(
        orgId,
        'quote-1',
        'APPROVE',
        undefined,
        userId,
      );
    });

    it('rejects "reject <number>: reason" without the AI, after a YES', async () => {
      const { service, aiService, quotesService } = makeService({
        identities: [linkedIdentity],
        quotes: [openQuote],
        aiError: new AiNotConfiguredException('nope'),
      });

      const proposed = await send(
        service,
        'reject QT-2026-0004: price too low',
      );
      expect(proposed.reply?.body).toContain('Reject quote QT-2026-0004');
      expect(proposed.reply?.body).toContain('price too low');
      expect(quotesService.sendSignal).not.toHaveBeenCalled();

      const done = await send(service, 'yes');
      expect(done.reply?.body).toContain('Rejected quote QT-2026-0004');
      expect(quotesService.sendSignal).toHaveBeenCalledWith(
        orgId,
        'quote-1',
        'REJECT',
        { reason: 'price too low' },
        userId,
      );
      expect(aiService.generateStructured).not.toHaveBeenCalled();
    });

    it('does not read "reject <number>" as a NO to a different pending approval notice', async () => {
      const prompt = {
        id: 'conv-approval',
        organizationId: orgId,
        provider,
        senderIdentifier,
        userId,
        skillName: CHANNEL_SKILLS.QUOTE_APPROVE,
        slots: {
          _approval: { requestId: 'r1', itemType: 'QUOTE', itemId: 'q9' },
        },
        status: 'AWAITING_CONFIRM',
        createdAt: Date.now() - 1000,
        expiresAt: new Date(Date.now() + 60_000),
      };
      const approvalReplies = { handle: jest.fn() };
      const { service } = makeService({
        identities: [linkedIdentity],
        quotes: [openQuote],
        conversations: [prompt],
        approvalReplies,
      });

      const result = await send(service, 'reject QT-2026-0004');
      expect(approvalReplies.handle).not.toHaveBeenCalled();
      expect(result.reply?.body).toContain('Reject quote QT-2026-0004');
    });
  });

  describe('linking', () => {
    const code = () => ({
      id: 'code-1',
      organizationId: orgId,
      userId,
      code: 'ABCD2345',
      consumedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    it('turns on chat approval alerts and says so', async () => {
      const prefs = {
        turnOnChatForNewLink: jest.fn().mockResolvedValue('ENABLED'),
      };
      const { service } = makeService({
        linkCodes: [code()],
        moduleRef: { get: jest.fn().mockReturnValue(prefs) },
      });

      const result = await send(service, 'ABCD2345');

      expect(prefs.turnOnChatForNewLink).toHaveBeenCalledWith(orgId, userId);
      expect(result.reply?.body).toContain('now linked');
      expect(result.reply?.body).toContain('Approval requests');
      expect(result.reply?.body).not.toMatch(/QT-\d{4}-\d+/);
    });

    it('keeps a channel choice the person made themselves, and says where to change it', async () => {
      const prefs = {
        turnOnChatForNewLink: jest.fn().mockResolvedValue('OWN_CHOICE'),
      };
      const { service } = makeService({
        linkCodes: [code()],
        moduleRef: { get: jest.fn().mockReturnValue(prefs) },
      });

      const result = await send(service, 'ABCD2345');
      expect(result.reply?.body).toContain('notification settings');
    });

    it('still links when the preferences cannot be changed', async () => {
      const prefs = {
        turnOnChatForNewLink: jest.fn().mockRejectedValue(new Error('db down')),
      };
      const { service, identities } = makeService({
        linkCodes: [code()],
        moduleRef: { get: jest.fn().mockReturnValue(prefs) },
      });

      const result = await send(service, 'ABCD2345');
      expect(result.reply?.body).toContain('now linked');
      expect(identities).toHaveLength(1);
    });
  });

  describe('permissions', () => {
    it('never offers a skill the sender lacks permission for', async () => {
      const { service, aiService } = makeService({
        identities: [linkedIdentity],
        permissions: [PERMISSIONS.QUOTE_APPROVE],
        aiResponses: [{ skill: CHANNEL_SKILLS.QUOTE_APPROVE, confidence: 0.9 }],
        quotes: [openQuote],
      });

      await send(service, 'order 500 sheets from Papertree');

      // The router is shown only permitted skills, so purchase_order.create
      // cannot be routed to in the first place.
      const prompt =
        aiService.generateStructured.mock.calls[0][1].messages[0].content;
      expect(prompt).toContain(CHANNEL_SKILLS.QUOTE_APPROVE);
      expect(prompt).not.toContain(CHANNEL_SKILLS.PURCHASE_ORDER_CREATE);
    });

    it('never offers the assistant-only channel skills to the staff bot', async () => {
      const { service, aiService } = makeService({
        identities: [linkedIdentity],
        permissions: [
          PERMISSIONS.QUOTE_APPROVE,
          PERMISSIONS.CHANNEL_READ,
          PERMISSIONS.CHANNEL_SEND,
        ],
        aiResponses: [{ skill: null, confidence: 0.99 }],
      });

      const result = await send(service, 'message Ada on WhatsApp');

      const prompt =
        aiService.generateStructured.mock.calls[0][1].messages[0].content;
      expect(prompt).toContain(CHANNEL_SKILLS.QUOTE_APPROVE);
      expect(prompt).not.toContain(CHANNEL_SKILLS.CHANNEL_MESSAGE_SEND);
      expect(prompt).not.toContain(CHANNEL_SKILLS.CHANNEL_THREAD_READ);
      // The help text lists only what the bot can actually do.
      expect(result.reply?.body).toContain('I can help with');
      expect(result.reply?.body).not.toContain('WhatsApp saying');
    });

    it('tells a sender with no permissions that they have none', async () => {
      const { service, aiService } = makeService({
        identities: [linkedIdentity],
        permissions: [],
      });

      const result = await send(service, 'approve QT-2026-0004');
      expect(result.reply?.body).toContain("don't have permission");
      expect(aiService.generateStructured).not.toHaveBeenCalled();
    });

    it('refuses APPROVE_AND_SEND without INVOICE_MANAGE', async () => {
      const { service } = makeService({
        identities: [linkedIdentity],
        permissions: [PERMISSIONS.QUOTE_APPROVE],
        quotes: [openQuote],
        aiResponses: [
          { skill: CHANNEL_SKILLS.QUOTE_APPROVE, confidence: 0.95 },
          { action: 'APPROVE_AND_SEND', quoteNumber: 'QT-2026-0004' },
        ],
      });

      const result = await send(service, 'approve QT-2026-0004 and send it');
      expect(result.reply?.body).toContain(
        "don't have permission to send invoices",
      );
    });

    it('blocks execution when permission is revoked between proposal and confirmation', async () => {
      const conversations = [
        {
          id: 'conv-1',
          organizationId: orgId,
          userId,
          provider,
          senderIdentifier,
          skillName: CHANNEL_SKILLS.QUOTE_APPROVE,
          slots: {
            _resolved: {
              quoteId: 'quote-1',
              quoteNumber: 'QT-2026-0004',
              alsoSend: false,
            },
          },
          status: 'AWAITING_CONFIRM',
          createdAt: Date.now(),
          expiresAt: new Date(Date.now() + 60_000),
        },
      ];
      const { service, quotesService } = makeService({
        identities: [linkedIdentity],
        conversations,
        permissions: [], // revoked since the proposal
      });

      const result = await send(service, 'yes');

      expect(result.reply?.body).toContain('permissions changed');
      expect(quotesService.sendSignal).not.toHaveBeenCalled();
    });
  });

  describe('confirmation', () => {
    const awaiting = () => [
      {
        id: 'conv-1',
        organizationId: orgId,
        userId,
        provider,
        senderIdentifier,
        skillName: CHANNEL_SKILLS.QUOTE_APPROVE,
        slots: {
          _resolved: {
            quoteId: 'quote-1',
            quoteNumber: 'QT-2026-0004',
            customerName: 'Acme Ltd',
            totalAmount: 1000,
            currency: 'USD',
            alsoSend: false,
          },
        },
        status: 'AWAITING_CONFIRM',
        createdAt: Date.now(),
        expiresAt: new Date(Date.now() + 60_000),
      },
    ];

    it('executes on an affirmative reply', async () => {
      const conversations = awaiting();
      const { service, quotesService } = makeService({
        identities: [linkedIdentity],
        conversations,
        quotes: [openQuote],
      });

      const result = await send(service, 'yes');

      expect(quotesService.sendSignal).toHaveBeenCalledTimes(1);
      expect(result.reply?.body).toContain('INV-2026-0001');
      expect(conversations[0].status).toBe('CONFIRMED');
    });

    it('cancels on a negative reply without executing', async () => {
      const conversations = awaiting();
      const { service, quotesService } = makeService({
        identities: [linkedIdentity],
        conversations,
        quotes: [openQuote],
      });

      const result = await send(service, 'no');

      expect(quotesService.sendSignal).not.toHaveBeenCalled();
      expect(result.reply?.body).toContain('Cancelled');
      expect(conversations[0].status).toBe('CANCELLED');
    });

    it('re-prompts on an ambiguous reply and leaves the row pending', async () => {
      const conversations = awaiting();
      const { service, quotesService } = makeService({
        identities: [linkedIdentity],
        conversations,
        quotes: [openQuote],
      });

      const result = await send(service, 'maybe later');

      expect(quotesService.sendSignal).not.toHaveBeenCalled();
      expect(result.reply?.body).toContain('Reply YES');
      expect(conversations[0].status).toBe('AWAITING_CONFIRM');
    });

    it('executes once when the same confirmation is delivered twice', async () => {
      const conversations = awaiting();
      const { service, quotesService } = makeService({
        identities: [linkedIdentity],
        conversations,
        quotes: [openQuote],
      });

      const first = await send(service, 'yes');
      const second = await send(service, 'yes');

      // A provider retrying a webhook it believed failed must not approve twice.
      expect(quotesService.sendSignal).toHaveBeenCalledTimes(1);
      expect(first.reply?.body).toContain('INV-2026-0001');
      expect(second.reply?.body).toContain('already done');
    });

    it('leaves a failed execution retryable instead of marking it done', async () => {
      const conversations = awaiting();
      const sendSignal = jest
        .fn()
        .mockRejectedValueOnce(new Error('workflow unavailable'))
        .mockImplementation(async (_t: string, id: string) => ({
          ...openQuote,
          id,
          status: QuoteStatus.APPROVED,
        }));
      const { service } = makeService({
        identities: [linkedIdentity],
        conversations,
        quotes: [openQuote],
        sendSignal,
      });

      const first = await send(service, 'yes');

      expect(first.reply?.body).toContain('workflow unavailable');
      expect(conversations[0].status).toBe('AWAITING_CONFIRM');
      expect((conversations[0] as any).resolvedAt).toBeNull();
      expect((conversations[0] as any).idempotencyKey).toBeNull();
      expect((conversations[0].slots as any)._lastError).toContain(
        'workflow unavailable',
      );

      const retry = await send(service, 'yes');

      expect(sendSignal).toHaveBeenCalledTimes(2);
      expect(retry.reply?.body).toContain('INV-2026-0001');
      expect(conversations[0].status).toBe('CONFIRMED');
    });

    it('reports a half-success honestly when sending the invoice fails', async () => {
      const conversations = awaiting();
      conversations[0].slots._resolved.alsoSend = true;
      const { service } = makeService({
        identities: [linkedIdentity],
        conversations,
        quotes: [openQuote],
        sendToCustomer: jest.fn(async () => {
          throw new Error('SMTP down');
        }),
      });

      const result = await send(service, 'yes');

      expect(result.reply?.body).toContain('approved');
      expect(result.reply?.body).toContain('SMTP down');
    });
  });

  describe('purchase order slot filling', () => {
    const poRoute = {
      skill: CHANNEL_SKILLS.PURCHASE_ORDER_CREATE,
      confidence: 0.93,
    };

    it('asks which material when the description is ambiguous, then resolves the choice in code', async () => {
      const { service, conversations, aiService } = makeService({
        identities: [linkedIdentity],
        suppliers: [papertree],
        materials: [boardSra2, boardB1],
        prices: [
          {
            supplierId: 'sup-1',
            materialId: 'mat-1',
            unitCost: 0.42,
            minOrderQty: null,
          },
        ],
        aiResponses: [
          poRoute,
          {
            supplierQuery: 'Papertree',
            lines: [{ materialQuery: '350gsm board', qty: 500 }],
          },
        ],
      });

      const ask = await send(
        service,
        'order 500 sheets of 350gsm board from Papertree',
      );
      expect(ask.reply?.body).toContain('BRD-350-SRA2');
      expect(ask.reply?.body).toContain('BRD-350-B1');
      expect(conversations[0].status).toBe('COLLECTING');

      const callsBefore = aiService.generateStructured.mock.calls.length;
      const proposal = await send(service, 'SRA2');

      // Answering a choice is deterministic — no model call, so no chance for
      // a model to invent an id.
      expect(aiService.generateStructured.mock.calls.length).toBe(callsBefore);
      expect(proposal.reply?.body).toContain('Papertree Ltd');
      expect(proposal.reply?.body).toContain('210.00 GBP');
      expect(proposal.reply?.body).toContain('DRAFT');
      expect(conversations[0].status).toBe('AWAITING_CONFIRM');
    });

    it('asks for a quantity rather than inventing one', async () => {
      const { service, conversations } = makeService({
        identities: [linkedIdentity],
        suppliers: [papertree],
        materials: [boardSra2],
        prices: [
          {
            supplierId: 'sup-1',
            materialId: 'mat-1',
            unitCost: 0.42,
            minOrderQty: null,
          },
        ],
        aiResponses: [
          poRoute,
          { supplierQuery: 'Papertree', lines: [{ materialQuery: 'SRA2' }] },
        ],
      });

      const result = await send(
        service,
        'order some SRA2 board from Papertree',
      );

      expect(result.reply?.body).toContain('How many');
      expect(conversations[0].status).toBe('COLLECTING');
    });

    it('refuses below the supplier minimum order quantity', async () => {
      const { service } = makeService({
        identities: [linkedIdentity],
        suppliers: [papertree],
        materials: [boardSra2],
        prices: [
          {
            supplierId: 'sup-1',
            materialId: 'mat-1',
            unitCost: 0.42,
            minOrderQty: 250,
          },
        ],
        aiResponses: [
          poRoute,
          {
            supplierQuery: 'Papertree',
            lines: [{ materialQuery: 'SRA2', qty: 10 }],
          },
        ],
      });

      const result = await send(service, 'order 10 SRA2 from Papertree');
      expect(result.reply?.body).toContain('minimum quantities of 250');
    });

    it('refuses when the supplier has no price on record', async () => {
      const { service } = makeService({
        identities: [linkedIdentity],
        suppliers: [papertree],
        materials: [boardSra2],
        prices: [],
        aiResponses: [
          poRoute,
          {
            supplierQuery: 'Papertree',
            lines: [{ materialQuery: 'SRA2', qty: 500 }],
          },
        ],
      });

      const result = await send(service, 'order 500 SRA2 from Papertree');
      expect(result.reply?.body).toContain('no price on record');
    });

    it('creates the order as a draft, priced from the supplier list', async () => {
      const createPurchaseOrder = jest.fn(async () => ({
        id: 'po-1',
        poNumber: 'PO-2026-0042',
        totalAmount: 210,
        currency: 'GBP',
      }));
      const conversations = [
        {
          id: 'conv-1',
          organizationId: orgId,
          userId,
          provider,
          senderIdentifier,
          skillName: CHANNEL_SKILLS.PURCHASE_ORDER_CREATE,
          slots: {
            _resolved: {
              supplierId: 'sup-1',
              supplierName: 'Papertree Ltd',
              currency: 'GBP',
              leadTimeDays: 3,
              lines: [
                {
                  materialId: 'mat-1',
                  description: '350gsm board SRA2',
                  qty: 500,
                  uom: 'SHEET',
                  unitCost: 0.42,
                },
              ],
            },
          },
          status: 'AWAITING_CONFIRM',
          createdAt: Date.now(),
          expiresAt: new Date(Date.now() + 60_000),
        },
      ];

      const { service, audit } = makeService({
        identities: [linkedIdentity],
        conversations,
        suppliers: [papertree],
        materials: [boardSra2],
        createPurchaseOrder,
      });

      const result = await send(service, 'yes');

      expect(createPurchaseOrder).toHaveBeenCalledTimes(1);
      const [, , input] = createPurchaseOrder.mock.calls[0] as any[];
      expect(input.lines[0].unitCost).toBe(0.42);
      expect(input.originMetadata.origin).toBe('AI_DRAFTED');
      expect(input.originMetadata.promptVersion).toBe('po-create/1');
      expect(result.reply?.body).toContain('PO-2026-0042');
      expect(result.reply?.body).toContain('draft');

      // The order was created by a service call, not an HTTP request, so the
      // audit row has to come from here or the trail would show a purchase
      // order that appeared from nowhere.
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          subjectType: 'PURCHASE_ORDER',
          origin: 'AI_DRAFTED',
          channel: 'TELEGRAM',
          promptVersion: 'po-create/1',
        }),
      );
    });
  });
});

describe('parsePlainQuoteCommand', () => {
  it.each([
    [
      'approve QT-2026-0005',
      { action: 'APPROVE', quoteNumber: 'QT-2026-0005' },
    ],
    [
      'Approve quote QT-2026-0005.',
      { action: 'APPROVE', quoteNumber: 'QT-2026-0005' },
    ],
    ['reject Q/26/17', { action: 'REJECT', quoteNumber: 'Q/26/17' }],
    [
      'reject QT-2026-0005: too thin',
      { action: 'REJECT', quoteNumber: 'QT-2026-0005', reason: 'too thin' },
    ],
    ['decline QT-2026-0005', { action: 'REJECT', quoteNumber: 'QT-2026-0005' }],
  ])('reads %j', (message, expected) => {
    expect(parsePlainQuoteCommand(message)).toEqual(expected);
  });

  it.each([
    'approve QT-2026-0005 and send it',
    'approve the Acme quote',
    'please approve QT-2026-0005',
    'approve',
  ])('leaves %j to the AI', (message) => {
    expect(parsePlainQuoteCommand(message)).toBeNull();
  });
});
