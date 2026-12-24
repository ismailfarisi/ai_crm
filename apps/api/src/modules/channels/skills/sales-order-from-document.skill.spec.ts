import { PERMISSIONS } from '@saas/shared';
import { SalesOrderFromDocumentSkill } from './sales-order-from-document.skill';
import { ChannelProviderType } from '../entities/channel-config.entity';
import { QuoteCreatedBy } from '../../quotes/entities/quote.entity';
import type { QuotesService } from '../../quotes/quotes.service';
import type { OrdersService } from '../../orders/orders.service';
import type { SkillContext } from './skill.types';

describe('SalesOrderFromDocumentSkill', () => {
  let quotesService: jest.Mocked<Partial<QuotesService>>;
  let ordersService: jest.Mocked<Partial<OrdersService>>;
  let skill: SalesOrderFromDocumentSkill;

  const ctx: SkillContext = {
    organizationId: 'org-1',
    userId: 'user-1',
    provider: ChannelProviderType.EMAIL_RESEND,
    senderIdentifier: 'buyer@acme.com',
    permissions: [
      PERMISSIONS.SALES_ORDER_UPDATE,
      PERMISSIONS.QUOTE_CREATE,
      PERMISSIONS.QUOTE_APPROVE,
    ],
    message: 'Customer sent PO-9912 accepting quote QT-2026-0004',
  };

  beforeEach(() => {
    quotesService = {
      findAllQuotes: jest.fn(),
      findQuoteById: jest.fn(),
      createQuote: jest.fn(),
      sendSignal: jest.fn(),
      newQuoteDefaults: jest.fn().mockResolvedValue({
        customerName: null,
        customerEmail: null,
        paymentTerms: null,
        currency: 'USD',
      }),
    };
    // The targeted lookups answer from whatever list a test gives findAllQuotes.
    const all = async (tenantId: string) =>
      ((await quotesService.findAllQuotes!(tenantId)) ?? []) as any[];
    quotesService.findQuoteByNumber = jest.fn(
      async (tenantId: string, number: string) =>
        (await all(tenantId)).find(
          (q) => q.quoteNumber?.toUpperCase() === number.toUpperCase(),
        ) ?? null,
    );
    quotesService.findOpenQuotesForCustomer = jest.fn(
      async (tenantId: string, name: string) =>
        (await all(tenantId)).filter(
          (q) =>
            (q.status === 'DRAFT' || q.status === 'AWAITING_APPROVAL') &&
            q.customerName?.toLowerCase().includes(name.toLowerCase()),
        ),
    );
    ordersService = {
      findByQuote: jest.fn(),
    };
    skill = new SalesOrderFromDocumentSkill(
      quotesService as unknown as QuotesService,
      ordersService as unknown as OrdersService,
    );
  });

  it('matches an existing open quote referenced in PO text', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([
      {
        id: 'q-1',
        quoteNumber: 'QT-2026-0004',
        status: 'DRAFT',
        customerName: 'Acme Corp',
        totalAmount: 3500,
        currency: 'USD',
        items: [
          {
            id: 'item-1',
            description: 'Packaging',
            quantity: 500,
            unitPrice: 7,
          },
        ],
      } as any,
    ]);
    ordersService.findByQuote = jest.fn().mockResolvedValue(null);

    const res = await skill.resolve(
      { quoteNumber: 'QT-2026-0004', customerPoNumber: 'PO-9912' },
      ctx,
    );
    expect(res.kind).toBe('resolved');
    if (res.kind === 'resolved') {
      expect(res.value.mode).toBe('MATCHED_QUOTE');
      expect(res.value.quoteNumber).toBe('QT-2026-0004');
      expect(res.value.customerPoNumber).toBe('PO-9912');
      expect(res.value.totalAmount).toBe(3500);
      expect(res.value.itemsCount).toBe(1);
    }
  });

  it('refuses if the quote already has an active sales order', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([
      {
        id: 'q-1',
        quoteNumber: 'QT-2026-0004',
        status: 'APPROVED',
        customerName: 'Acme Corp',
      } as any,
    ]);
    ordersService.findByQuote = jest.fn().mockResolvedValue({
      id: 'so-1',
      orderNumber: 'SO-2026-0001',
      status: 'OPEN',
    } as any);

    const res = await skill.resolve(
      { quoteNumber: 'QT-2026-0004', customerPoNumber: 'PO-9912' },
      ctx,
    );
    expect(res.kind).toBe('refused');
    if (res.kind === 'refused') {
      expect(res.reason).toContain('already has Sales Order SO-2026-0001');
    }
  });

  it('refuses if the quote is not in an approvable status', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([
      {
        id: 'q-1',
        quoteNumber: 'QT-2026-0004',
        status: 'REJECTED',
        customerName: 'Acme Corp',
      } as any,
    ]);
    ordersService.findByQuote = jest.fn().mockResolvedValue(null);

    const res = await skill.resolve(
      { quoteNumber: 'QT-2026-0004', customerPoNumber: 'PO-9912' },
      ctx,
    );
    expect(res.kind).toBe('refused');
    if (res.kind === 'refused') {
      expect(res.reason).toContain('already rejected');
    }
  });

  it('refuses if the quote number cannot be found', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([]);

    const res = await skill.resolve(
      { quoteNumber: 'QT-2026-9999', customerPoNumber: 'PO-9912' },
      { ...ctx, message: 'PO-9912 for QT-2026-9999' },
    );
    expect(res.kind).toBe('refused');
    if (res.kind === 'refused') {
      expect(res.reason).toContain("couldn't find quote QT-2026-9999");
    }
  });

  it('matches open quote by customer name when single candidate exists', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([
      {
        id: 'q-5',
        quoteNumber: 'QT-2026-0005',
        status: 'AWAITING_APPROVAL',
        customerName: 'Acme Corp',
        totalAmount: 1500,
        currency: 'USD',
        items: [{ id: 'i-1' }],
      } as any,
    ]);
    ordersService.findByQuote = jest.fn().mockResolvedValue(null);

    const res = await skill.resolve(
      { customerName: 'Acme', customerPoNumber: 'PO-1234' },
      { ...ctx, message: 'Turn PO-1234 from Acme into an order' },
    );
    expect(res.kind).toBe('resolved');
    if (res.kind === 'resolved') {
      expect(res.value.mode).toBe('MATCHED_QUOTE');
      expect(res.value.quoteId).toBe('q-5');
      expect(res.value.quoteNumber).toBe('QT-2026-0005');
      expect(res.value.customerPoNumber).toBe('PO-1234');
    }
  });

  it('asks question when multiple open quotes exist for the customer', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([
      {
        id: 'q-1',
        quoteNumber: 'QT-2026-0001',
        status: 'DRAFT',
        customerName: 'Acme Corp',
        totalAmount: 1000,
        currency: 'USD',
      } as any,
      {
        id: 'q-2',
        quoteNumber: 'QT-2026-0002',
        status: 'AWAITING_APPROVAL',
        customerName: 'Acme Corp',
        totalAmount: 2000,
        currency: 'USD',
      } as any,
    ]);

    const res = await skill.resolve(
      { customerName: 'Acme Corp', customerPoNumber: 'PO-8811' },
      { ...ctx, message: 'Customer PO-8811 from Acme Corp' },
    );
    expect(res.kind).toBe('question');
    if (res.kind === 'question') {
      expect(res.question).toContain('QT-2026-0001');
      expect(res.question).toContain('QT-2026-0002');
    }
  });

  it('stages a new draft quote when customer sends PO without existing quote', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([]);
    quotesService.createQuote = jest.fn().mockResolvedValue({
      id: 'q-2',
      quoteNumber: 'QT-2026-0010',
      status: 'DRAFT',
      customerName: 'Brightline Ltd',
      totalAmount: 1200,
      currency: 'USD',
      items: [
        {
          id: 'item-2',
          description: '100x Custom Folders',
          quantity: 100,
          unitPrice: 12,
        },
      ],
    } as any);
    ordersService.findByQuote = jest.fn().mockResolvedValue(null);

    const res = await skill.resolve(
      {
        customerName: 'Brightline Ltd',
        customerPoNumber: 'PO-5501',
        description: '100 custom folders',
        totalAmount: 1200,
      },
      { ...ctx, message: 'PO-5501 from Brightline Ltd for 100 custom folders' },
    );

    expect(res.kind).toBe('resolved');
    if (res.kind !== 'resolved') return;
    expect(res.value.mode).toBe('NEW_QUOTE');
    expect(res.value.customerName).toBe('Brightline Ltd');
    expect(res.value.customerPoNumber).toBe('PO-5501');
    expect(res.value.totalAmount).toBe(1200);
    // Nothing is persisted before the user confirms: a NO or an expiry must
    // not leave an orphaned AI draft quote behind.
    expect(res.value.quoteId).toBeNull();
    expect(quotesService.createQuote).not.toHaveBeenCalled();
    // The preview is computed without a persisted quote.
    const preview = await skill.preview(res.value, ctx);
    expect(preview).toContain('Brightline Ltd');
    expect(preview).toContain('PO-5501');
    // The pending payload survives a jsonb round trip.
    const carried = JSON.parse(JSON.stringify(res.value));

    quotesService.sendSignal = jest.fn().mockResolvedValue({ id: 'q-2' });
    ordersService.findByQuote = jest
      .fn()
      .mockResolvedValue({ id: 'so-2', orderNumber: 'SO-2026-0002' });
    const outcome = await skill.execute(carried, ctx);

    expect(quotesService.createQuote).toHaveBeenCalledTimes(1);
    expect(quotesService.createQuote).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({
        title: expect.stringContaining('PO-5501'),
        customerEmail: 'buyer@acme.com',
      }),
    );
    expect(quotesService.sendSignal).toHaveBeenCalledWith(
      'org-1',
      'q-2',
      'APPROVE',
    );
    expect(outcome.reply).toContain('SO-2026-0002');
    expect(outcome.reply).toContain('QT-2026-0010');
  });

  it('reuses the quote it already created when a failed approval is retried', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([]);
    quotesService.createQuote = jest
      .fn()
      .mockResolvedValueOnce({ id: 'q-7', quoteNumber: 'QT-2026-0070' })
      .mockResolvedValueOnce({ id: 'q-8', quoteNumber: 'QT-2026-0080' });
    ordersService.findByQuote = jest.fn().mockResolvedValue(null);

    const res = await skill.resolve(
      { customerName: 'Brightline Ltd', customerPoNumber: 'PO-7701', description: 'folders' },
      { ...ctx, message: 'PO-7701 from Brightline Ltd for folders' },
    );
    if (res.kind !== 'resolved') throw new Error('expected resolved');

    quotesService.findQuoteById = jest
      .fn()
      .mockResolvedValue({ id: 'q-7', quoteNumber: 'QT-2026-0070', status: 'DRAFT' });
    // What ChannelCommandService does: the conversation's slots (jsonb) carry
    // the resolved value; execute gets that object, and on failure the slots
    // are written back so the next YES re-executes from them.
    const slots = JSON.parse(JSON.stringify({ resolved: res.value }));

    quotesService.sendSignal = jest
      .fn()
      .mockRejectedValueOnce(new Error('approval workflow unavailable'))
      .mockResolvedValueOnce({ id: 'q-7' });
    await expect(skill.execute(slots.resolved, ctx)).rejects.toThrow(
      'approval workflow unavailable',
    );
    const persisted = JSON.parse(JSON.stringify(slots));

    ordersService.findByQuote = jest
      .fn()
      .mockResolvedValue({ id: 'so-7', orderNumber: 'SO-2026-0007' });
    const outcome = await skill.execute(persisted.resolved, ctx);

    expect(quotesService.createQuote).toHaveBeenCalledTimes(1);
    expect(quotesService.sendSignal).toHaveBeenCalledTimes(2);
    expect(quotesService.sendSignal).toHaveBeenLastCalledWith('org-1', 'q-7', 'APPROVE');
    expect(outcome.reply).toContain('QT-2026-0070');
    expect(outcome.reply).toContain('SO-2026-0007');
  });

  it('does not re-approve on retry when the earlier attempt already provisioned the order', async () => {
    quotesService.createQuote = jest
      .fn()
      .mockResolvedValue({ id: 'q-9', quoteNumber: 'QT-2026-0090' });
    // Approval went through, then the order lookup failed.
    quotesService.sendSignal = jest.fn().mockResolvedValue({ id: 'q-9' });
    quotesService.findQuoteById = jest
      .fn()
      .mockResolvedValue({ id: 'q-9', quoteNumber: 'QT-2026-0090', status: 'APPROVED' });
    ordersService.findByQuote = jest
      .fn()
      .mockRejectedValueOnce(new Error('db blip'))
      .mockResolvedValue({ id: 'so-9', orderNumber: 'SO-2026-0009' });

    const resolved: any = {
      mode: 'NEW_QUOTE',
      quoteId: null,
      newQuote: { title: 'PO X', customerName: 'Acme', prompt: 'p', notes: 'n' },
      quoteNumber: '(new)',
      customerPoNumber: 'PO-X',
      customerName: 'Acme',
      totalAmount: 0,
      currency: 'USD',
      itemsCount: 1,
    };
    await expect(skill.execute(resolved, ctx)).rejects.toThrow('db blip');
    const outcome = await skill.execute(JSON.parse(JSON.stringify(resolved)), ctx);

    expect(quotesService.createQuote).toHaveBeenCalledTimes(1);
    expect(quotesService.sendSignal).toHaveBeenCalledTimes(1);
    expect(outcome.resultId).toBe('so-9');
  });

  it('refuses staging new quote if lacking QUOTE_CREATE or QUOTE_APPROVE permission', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([]);

    const unpermittedCtx: SkillContext = {
      ...ctx,
      message: 'PO-3001 for New Client: Sample items',
      permissions: [PERMISSIONS.SALES_ORDER_UPDATE], // missing QUOTE_CREATE and QUOTE_APPROVE
    };

    const res = await skill.resolve(
      {
        customerName: 'New Client',
        customerPoNumber: 'PO-3001',
        description: 'Sample items',
      },
      unpermittedCtx,
    );

    expect(res.kind).toBe('refused');
    if (res.kind === 'refused') {
      expect(res.reason).toBe(
        'Creating a new order requires permission to create and approve quotes.',
      );
    }
  });

  it('asks question when neither quote nor customer can be identified', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([]);

    const res = await skill.resolve(
      {},
      { ...ctx, message: 'here is a document' },
    );
    expect(res.kind).toBe('question');
    if (res.kind === 'question') {
      expect(res.question).toContain('quote number');
      expect(res.question).toContain('customer name');
    }
  });

  it('refuses if slot data is invalid', async () => {
    const res = await skill.resolve({ totalAmount: -500 }, ctx);
    expect(res.kind).toBe('refused');
    if (res.kind === 'refused') {
      expect(res.reason).toContain('could not make sense');
    }
  });

  it('generates confirmation preview and provisions sales order upon approval', async () => {
    const resolved = {
      mode: 'MATCHED_QUOTE' as const,
      quoteId: 'q-1',
      quoteNumber: 'QT-2026-0004',
      customerPoNumber: 'PO-9912',
      customerName: 'Acme Corp',
      totalAmount: 3500,
      currency: 'USD',
      itemsCount: 1,
    };

    const preview = await skill.preview(resolved, ctx);
    expect(preview).toContain('PO-9912');
    expect(preview).toContain('QT-2026-0004');
    expect(preview).toContain('Acme Corp');
    expect(preview).toContain('3500 USD');
    expect(preview).toContain('Reply YES to confirm or NO to cancel.');

    quotesService.sendSignal = jest
      .fn()
      .mockResolvedValue({ id: 'q-1', quoteNumber: 'QT-2026-0004' } as any);
    // No order before the approval; the approval raises it.
    ordersService.findByQuote = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ id: 'so-1', orderNumber: 'SO-2026-0009' } as any);

    const outcome = await skill.execute(resolved, ctx);
    expect(outcome.resultType).toBe('SALES_ORDER');
    expect(outcome.resultId).toBe('so-1');
    expect(outcome.reply).toContain('SO-2026-0009');
    expect(quotesService.sendSignal).toHaveBeenCalledWith(
      'org-1',
      'q-1',
      'APPROVE',
    );
    expect(ordersService.findByQuote).toHaveBeenCalledWith('org-1', 'q-1');
  });

  it('handles execute fallback when findByQuote returns null', async () => {
    const resolved = {
      mode: 'NEW_QUOTE' as const,
      quoteId: 'q-2',
      quoteNumber: 'QT-2026-0010',
      customerPoNumber: 'PO-5501',
      customerName: 'Brightline Ltd',
      totalAmount: 1200,
      currency: 'USD',
      itemsCount: 2,
    };

    quotesService.sendSignal = jest
      .fn()
      .mockResolvedValue({ id: 'q-2', quoteNumber: 'QT-2026-0010' } as any);
    quotesService.findQuoteById = jest
      .fn()
      .mockResolvedValue({ id: 'q-2', status: 'DRAFT' } as any);
    ordersService.findByQuote = jest.fn().mockResolvedValue(null);

    const outcome = await skill.execute(resolved, ctx);
    expect(quotesService.sendSignal).toHaveBeenCalledWith('org-1', 'q-2', 'APPROVE');
    expect(outcome.resultType).toBe('SALES_ORDER');
    expect(outcome.resultId).toBe('q-2');
    expect(outcome.reply).toContain('(provisioned)');
  });

  it('ignores cancelled existing order and allows quote matching', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([
      {
        id: 'q-1',
        quoteNumber: 'QT-2026-0004',
        status: 'DRAFT',
        customerName: 'Acme Corp',
        totalAmount: 3500,
        currency: 'USD',
        items: [],
      } as any,
    ]);
    ordersService.findByQuote = jest.fn().mockResolvedValue({
      id: 'so-old',
      orderNumber: 'SO-2026-0000',
      status: 'CANCELLED',
    } as any);

    const res = await skill.resolve(
      { quoteNumber: 'QT-2026-0004', customerPoNumber: 'PO-9912' },
      ctx,
    );
    expect(res.kind).toBe('resolved');
    if (res.kind === 'resolved') {
      expect(res.value.mode).toBe('MATCHED_QUOTE');
    }
  });

  it('refuses customer name match if the matched quote already has an active order', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([
      {
        id: 'q-1',
        quoteNumber: 'QT-2026-0004',
        status: 'DRAFT',
        customerName: 'Acme Corp',
      } as any,
    ]);
    ordersService.findByQuote = jest.fn().mockResolvedValue({
      id: 'so-1',
      orderNumber: 'SO-2026-0001',
      status: 'OPEN',
    } as any);

    const res = await skill.resolve(
      { customerName: 'Acme Corp', customerPoNumber: 'PO-9912' },
      { ...ctx, message: 'Turn PO-9912 from Acme Corp into an order' },
    );
    expect(res.kind).toBe('refused');
    if (res.kind === 'refused') {
      expect(res.reason).toContain('already has Sales Order SO-2026-0001');
    }
  });

  it('generates confirmation preview for NEW_QUOTE mode', async () => {
    const resolved = {
      mode: 'NEW_QUOTE' as const,
      quoteId: 'q-2',
      quoteNumber: 'QT-2026-0010',
      customerPoNumber: 'PO-5501',
      customerName: 'Brightline Ltd',
      totalAmount: 1200,
      currency: 'USD',
      itemsCount: 2,
    };

    const preview = await skill.preview(resolved, ctx);
    expect(preview).toContain('Create and provision Sales Order');
    expect(preview).toContain('PO-5501');
    expect(preview).toContain('Brightline Ltd');
    expect(preview).toContain('QT-2026-0010');
    expect(preview).toContain('1200 USD (2 line items)');
    expect(preview).toContain('Reply YES to confirm or NO to cancel.');
  });

  it('extracts PO reference with hash and spaces from message', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([
      {
        id: 'q-1',
        quoteNumber: 'QT-2026-0004',
        status: 'DRAFT',
        customerName: 'Acme Corp',
        totalAmount: 3500,
        currency: 'USD',
        items: [],
      } as any,
    ]);
    ordersService.findByQuote = jest.fn().mockResolvedValue(null);

    const res = await skill.resolve(
      {},
      {
        ...ctx,
        message: 'customer sent PO #4551 for quote QT-2026-0004',
      },
    );
    expect(res.kind).toBe('resolved');
    if (res.kind === 'resolved') {
      expect(res.value.customerPoNumber).toBe('PO #4551');
      expect(res.value.quoteNumber).toBe('QT-2026-0004');
    }
  });

  it('sets customerEmail to undefined when senderIdentifier is not an email', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([]);
    quotesService.createQuote = jest.fn().mockResolvedValue({
      id: 'q-3',
      quoteNumber: 'QT-2026-0011',
      status: 'DRAFT',
      customerName: 'WhatsApp Client',
      totalAmount: 500,
      currency: 'USD',
      items: [],
    } as any);

    const whatsappCtx: SkillContext = {
      ...ctx,
      provider: ChannelProviderType.WHATSAPP_META,
      senderIdentifier: '+1234567890',
      message: 'PO-7700 for WhatsApp Client: widgets',
    };

    const res = await skill.resolve(
      {
        customerName: 'WhatsApp Client',
        customerPoNumber: 'PO-7700',
        description: 'widgets',
      },
      whatsappCtx,
    );
    expect(quotesService.createQuote).not.toHaveBeenCalled();
    if (res.kind !== 'resolved') throw new Error('expected resolved');
    await skill.execute(res.value, whatsappCtx);

    expect(quotesService.createQuote).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({
        customerEmail: undefined,
      }),
    );
  });

  it('uses customerEmail from validated slots and sets createdBy to QuoteCreatedBy.AI', async () => {
    quotesService.findAllQuotes = jest.fn().mockResolvedValue([]);
    quotesService.createQuote = jest.fn().mockResolvedValue({
      id: 'q-4',
      quoteNumber: 'QT-2026-0012',
      status: 'DRAFT',
      customerName: 'New Corp',
      totalAmount: 800,
      currency: 'USD',
      items: [],
    } as any);

    const res = await skill.resolve(
      {
        customerName: 'New Corp',
        customerPoNumber: 'PO-9900',
        customerEmail: 'billing@newcorp.com',
        description: 'supplies',
      },
      { ...ctx, message: 'PO-9900 from New Corp for supplies' },
    );
    expect(quotesService.createQuote).not.toHaveBeenCalled();
    if (res.kind !== 'resolved') throw new Error('expected resolved');
    await skill.execute(res.value, ctx);

    expect(quotesService.createQuote).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({
        customerEmail: 'billing@newcorp.com',
        createdBy: QuoteCreatedBy.AI,
      }),
    );
  });

  it('refuses if customerEmail format is invalid', async () => {
    const res = await skill.resolve(
      {
        customerName: 'Acme Corp',
        customerPoNumber: 'PO-9912',
        customerEmail: 'not-an-email',
      },
      ctx,
    );
    expect(res.kind).toBe('refused');
    if (res.kind === 'refused') {
      expect(res.reason).toBe('I could not make sense of the purchase order.');
    }
  });

  describe('a PO sent as a file', () => {
    const quote = {
      id: 'q-1',
      quoteNumber: 'QT-2026-0004',
      status: 'DRAFT',
      customerName: 'Acme Corp',
      totalAmount: 3675,
      subtotalAmount: 3500,
      currency: 'AED',
      items: [
        { id: 'i-1', type: 'product', description: 'Custom mailer box kraft', quantity: 500, unitPrice: 7, subtotal: 3500 },
      ],
    };
    const reading = (overrides: Record<string, unknown> = {}) => ({
      is_purchase_order: true,
      po_number: 'PO-9912',
      po_date: '2026-12-20',
      customer_name: 'Acme Corp',
      quote_number: 'QT-2026-0004',
      currency: 'AED',
      lines: [
        { description: 'Kraft mailer box custom', quantity: 500, unit_price: 7, line_total: 3500 },
      ],
      subtotal: 3500,
      tax: 175,
      total: 3675,
      delivery_date: '2027-01-10',
      payment_terms: '30 days',
      ...overrides,
    });
    let poReader: { read: jest.Mock };
    let channels: { downloadMedia: jest.Mock };
    const fileCtx: SkillContext = {
      ...ctx,
      provider: ChannelProviderType.WHATSAPP_META,
      message: 'PO attached',
      attachment: { id: 'media-1', mimeType: 'application/pdf', filename: 'po.pdf' },
    };

    beforeEach(() => {
      poReader = { read: jest.fn().mockResolvedValue({ reading: reading(), model: 'm' }) };
      channels = {
        downloadMedia: jest
          .fn()
          .mockResolvedValue({ buffer: Buffer.from('%PDF'), mimeType: 'application/pdf' }),
      };
      skill = new SalesOrderFromDocumentSkill(
        quotesService as unknown as QuotesService,
        ordersService as unknown as OrdersService,
        poReader as never,
        () => channels as never,
      );
      quotesService.findAllQuotes = jest.fn().mockResolvedValue([quote]);
      ordersService.findByQuote = jest.fn().mockResolvedValue(null);
    });

    it('takes a file', () => {
      expect(skill.attachment).toBe('optional');
    });

    it('reads the PO, finds its quote and says it matches', async () => {
      const res = await skill.resolve({}, fileCtx);
      expect(channels.downloadMedia).toHaveBeenCalledWith(
        'org-1',
        ChannelProviderType.WHATSAPP_META,
        'media-1',
        expect.any(Number),
      );
      expect(poReader.read).toHaveBeenCalledWith(
        'org-1',
        expect.objectContaining({ type: 'document', mimeType: 'application/pdf' }),
        'PO attached',
        'user-1',
      );
      expect(res.kind).toBe('resolved');
      if (res.kind !== 'resolved') return;
      expect(res.value).toMatchObject({
        mode: 'MATCHED_QUOTE',
        quoteId: 'q-1',
        customerPoNumber: 'PO-9912',
        differences: [],
        deliveryDate: '2027-01-10',
      });
      const preview = await skill.preview(res.value, fileCtx);
      expect(preview).toContain('The PO matches the quote');
      expect(preview).toContain('Delivery asked for: 2027-01-10');
    });

    it('lists every difference between the PO and the quote', async () => {
      poReader.read.mockResolvedValue({
        reading: reading({
          lines: [{ description: 'Kraft mailer box custom', quantity: 600, unit_price: 6.5, line_total: 3900 }],
          subtotal: 3900,
          total: 4095,
        }),
        model: 'm',
      });
      const res = await skill.resolve({}, fileCtx);
      if (res.kind !== 'resolved') throw new Error(res.kind);
      expect(res.value.differences).toHaveLength(3);
      const preview = await skill.preview(res.value, fileCtx);
      expect(preview).toContain('The PO does not match the quote:');
      expect(preview).toContain('the PO orders 600; the quote has 500');
      expect(preview).toContain('6.50 each');
    });

    it('refuses a file that is not a purchase order', async () => {
      poReader.read.mockResolvedValue({ reading: reading({ is_purchase_order: false }), model: 'm' });
      const res = await skill.resolve({}, fileCtx);
      expect(res).toMatchObject({ kind: 'refused', reason: expect.stringContaining('does not look like a purchase order') });
    });

    it('refuses a file type it cannot read, without downloading it', async () => {
      const res = await skill.resolve({}, {
        ...fileCtx,
        attachment: { id: 'media-2', mimeType: 'application/zip' },
      });
      expect(res.kind).toBe('refused');
      expect(channels.downloadMedia).not.toHaveBeenCalled();
    });

    it('keeps the reading when it has to ask which quote', async () => {
      quotesService.findAllQuotes = jest.fn().mockResolvedValue([
        { ...quote, quoteNumber: 'QT-2026-0005', id: 'q-5' },
        { ...quote, quoteNumber: 'QT-2026-0006', id: 'q-6' },
      ]);
      poReader.read.mockResolvedValue({ reading: reading({ quote_number: null }), model: 'm' });
      const res = await skill.resolve({}, fileCtx);
      expect(res.kind).toBe('question');
      if (res.kind !== 'question') return;
      expect(res.slots._po).toMatchObject({ po_number: 'PO-9912' });

      // The next turn reuses the reading instead of fetching the file again.
      poReader.read.mockClear();
      await skill.resolve({ ...res.slots, quoteNumber: 'QT-2026-0005' }, { ...ctx, message: 'QT-2026-0005' });
      expect(poReader.read).not.toHaveBeenCalled();
    });

    it("drafts a new quote from the customer's own lines and currency when no quote fits", async () => {
      quotesService.findAllQuotes = jest.fn().mockResolvedValue([]);
      poReader.read.mockResolvedValue({
        reading: reading({ quote_number: null, customer_name: 'New Buyer FZE', currency: 'sar' }),
        model: 'm',
      });
      const res = await skill.resolve({}, fileCtx);
      if (res.kind !== 'resolved') throw new Error(res.kind);
      expect(res.value.mode).toBe('NEW_QUOTE');
      expect(res.value.currency).toBe('SAR');
      expect(res.value.newQuote?.items).toEqual([
        { description: 'Kraft mailer box custom', quantity: 500, unitPrice: 7 },
      ]);

      quotesService.createQuote = jest.fn().mockResolvedValue({ id: 'q-9', quoteNumber: 'QT-2026-0009' });
      quotesService.sendSignal = jest.fn().mockResolvedValue({});
      await skill.execute(res.value, fileCtx);
      expect(quotesService.createQuote).toHaveBeenCalledWith(
        'org-1',
        expect.objectContaining({
          currency: 'SAR',
          items: [expect.objectContaining({ description: 'Kraft mailer box custom', quantity: 500, unitPrice: 7, subtotal: 3500, type: 'product' })],
        }),
      );
    });

    it('does not approve twice when the quote already has an order', async () => {
      ordersService.findByQuote = jest
        .fn()
        .mockResolvedValue({ id: 'so-1', orderNumber: 'SO-2026-0001', status: 'CONFIRMED' });
      quotesService.sendSignal = jest.fn();
      const outcome = await skill.execute(
        {
          mode: 'MATCHED_QUOTE',
          quoteId: 'q-1',
          quoteNumber: 'QT-2026-0004',
          customerPoNumber: 'PO-9912',
          customerName: 'Acme Corp',
          totalAmount: 3675,
          currency: 'AED',
          itemsCount: 1,
        },
        fileCtx,
      );
      expect(quotesService.sendSignal).not.toHaveBeenCalled();
      expect(outcome.reply).toContain('already has Sales Order SO-2026-0001');
    });
  });
});
