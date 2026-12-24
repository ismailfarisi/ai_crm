import { PERMISSIONS } from '@saas/shared';
import { AiProviderError } from '../ai/interfaces/ai-provider.interface';
import { RfqIntakeStatus } from './entities/rfq-intake.entity';
import { MAX_ATTEMPTS, RfqInboxService } from './rfq-inbox.service';

const TENANT = '11111111-1111-1111-1111-111111111111';
const THREAD = '22222222-2222-2222-2222-222222222222';
const MESSAGE = '33333333-3333-3333-3333-333333333333';

type Mock = jest.Mock;

function pricedLine(overrides: Record<string, unknown> = {}) {
  return {
    status: 'priced',
    templateKey: 'rigid-box',
    questions: [],
    assumptions: [],
    warnings: [],
    ruleFlags: [],
    extras: [],
    ...overrides,
  };
}

function setup(
  options: {
    autoDraft?: boolean;
    aiConfigured?: boolean;
    fromEmail?: string;
    subject?: string;
    body?: string;
    claimed?: boolean;
    attachments?: {
      id: string;
      mimeType: string;
      sizeBytes: number;
      filename: string;
    }[];
    check?: { is_rfq: boolean; confidence: number; reason: string };
    lines?: ReturnType<typeof pricedLine>[];
    customer?: { id: string; companyName: string } | null;
    poReading?: Record<string, unknown> | null;
    quote?: Record<string, unknown> | null;
    existingOrder?: Record<string, unknown> | null;
  } = {},
) {
  const message = {
    id: MESSAGE,
    tenantId: TENANT,
    threadId: THREAD,
    fromEmail: options.fromEmail ?? 'buyer@client.ae',
    fromName: 'Sara Buyer',
    toEmails: [{ email: 'info@shop.ae' }],
    subject: options.subject ?? 'Request for quotation: rigid boxes',
    bodyText:
      options.body ?? 'Please quote 1,000 rigid boxes 200x150x80 mm with foil.',
    sentAt: new Date('2026-12-24T08:00:00Z'),
    hasAttachments: Boolean(options.attachments?.length),
  };
  const dataSource = {
    query: jest.fn(async (sql: string) => {
      if (sql.startsWith('INSERT INTO rfq_intakes')) {
        return options.claimed === false
          ? []
          : [{ id: 'intake-1', attempts: 1 }];
      }
      if (sql.startsWith('UPDATE rfq_intakes')) {
        return [[{ id: 'intake-1', attempts: 2 }], 1];
      }
      return [];
    }),
  };
  const intakes = { update: jest.fn().mockResolvedValue(undefined) };
  const messages = { findOne: jest.fn().mockResolvedValue(message) };
  const threads = {
    findOne: jest.fn().mockResolvedValue({
      id: THREAD,
      tenantId: TENANT,
      subject: message.subject,
    }),
  };
  const attachments = {
    find: jest.fn().mockResolvedValue(options.attachments ?? []),
  };
  const accounts = {
    find: jest.fn().mockResolvedValue([{ emailAddress: 'info@shop.ae' }]),
  };
  const customerQuery = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getOne: jest.fn().mockResolvedValue(options.customer ?? null),
  };
  const customers = { createQueryBuilder: jest.fn(() => customerQuery) };
  const tenantContext = {
    runAsSystem: jest.fn((fn: () => Promise<unknown>) => fn()),
    runWithTenant: jest.fn((_t: string, fn: () => Promise<unknown>) => fn()),
  };
  const ai = {
    isConfigured: jest.fn().mockResolvedValue(options.aiConfigured ?? true),
    generateStructured: jest.fn().mockResolvedValue({
      data: options.check ?? {
        is_rfq: true,
        confidence: 0.9,
        reason: 'asks for a price',
      },
      model: 'anthropic/claude-haiku-5.5',
      usage: { inputTokens: 1, outputTokens: 1 },
    }),
  };
  const playbooks = {
    get: jest.fn().mockResolvedValue({
      enquiries: {
        ownAddresses: ['shop.ae'],
        slaDays: 2,
        autoDraft: options.autoDraft ?? true,
      },
    }),
  };
  const draft = {
    extraction: { items: [] },
    lines: options.lines ?? [pricedLine()],
    ruleFlags: [],
    replyTerms: {},
  };
  const rfqCosting = {
    draftFromText: jest.fn().mockResolvedValue(draft),
    draftFromDocument: jest.fn().mockResolvedValue(draft),
  };
  const quotes = {
    findQuoteByNumber: jest.fn().mockResolvedValue(options.quote ?? null),
    findOpenQuotesForCustomer: jest
      .fn()
      .mockResolvedValue(options.quote ? [options.quote] : []),
    createQuote: jest.fn().mockResolvedValue({
      id: 'quote-1',
      quoteNumber: 'Q-0042',
      customerName: 'Sara Buyer',
    }),
  };
  const email = {
    fetchAttachmentForSystem: jest.fn().mockResolvedValue({
      filename: 'rfq.pdf',
      mimeType: 'application/pdf',
      data: Buffer.from('%PDF-1.4'),
    }),
  };
  const notices = { notify: jest.fn().mockResolvedValue(undefined) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const poReader = {
    read: jest.fn().mockResolvedValue({
      reading: options.poReading ?? null,
      model: 'anthropic/claude-haiku-5.5',
    }),
  };
  const orders = {
    findByQuote: jest.fn().mockResolvedValue(options.existingOrder ?? null),
  };

  const service = new RfqInboxService(
    dataSource as never,
    intakes as never,
    messages as never,
    threads as never,
    attachments as never,
    accounts as never,
    customers as never,
    tenantContext as never,
    ai as never,
    playbooks as never,
    rfqCosting as never,
    quotes as never,
    email as never,
    notices as never,
    audit as never,
    poReader as never,
    orders as never,
  );
  return {
    poReader,
    orders,
    service,
    dataSource,
    intakes,
    ai,
    rfqCosting,
    quotes,
    email,
    notices,
    audit,
    customerQuery,
  };
}

const candidate = (overrides: Record<string, unknown> = {}) => ({
  message_id: MESSAGE,
  tenant_id: TENANT,
  thread_id: THREAD,
  intake_id: null,
  attempts: null,
  ...overrides,
});

const savedStatus = (intakes: { update: Mock }) =>
  intakes.update.mock.calls[0][1] as {
    status: RfqIntakeStatus;
    reason: string | null;
  };

describe('RfqInboxService', () => {
  it('drafts a quote from a plain RFQ email and tells the people who look after quotes', async () => {
    const t = setup({ customer: { id: 'cust-1', companyName: 'Client LLC' } });

    await expect(t.service.handle(candidate())).resolves.toBe(
      RfqIntakeStatus.DRAFTED,
    );

    // The words already say it is a request for a price: no AI check.
    expect(t.ai.generateStructured).not.toHaveBeenCalled();
    expect(t.rfqCosting.draftFromText).toHaveBeenCalledWith(
      TENANT,
      expect.stringContaining('Please quote 1,000 rigid boxes'),
    );
    const [, payload, opts] = t.quotes.createQuote.mock.calls[0];
    expect(payload).toMatchObject({
      customerId: 'cust-1',
      customerName: 'Client LLC',
      customerEmail: 'buyer@client.ae',
      createdBy: 'AI',
    });
    expect(opts).toMatchObject({ draftFromPrompt: true });
    expect(opts.draft.lines).toHaveLength(1);
    expect(t.notices.notify).toHaveBeenCalledWith(
      TENANT,
      [PERMISSIONS.QUOTE_UPDATE],
      expect.objectContaining({
        type: 'RFQ_DRAFTED',
        link: '/quotes/quote-1',
        entityId: 'quote-1',
      }),
    );
    expect(t.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        origin: 'AI_DRAFTED',
        channel: 'EMAIL',
        subjectId: 'quote-1',
      }),
    );
    expect(t.intakes.update).toHaveBeenCalledWith(
      { id: 'intake-1', tenantId: TENANT },
      expect.objectContaining({
        status: RfqIntakeStatus.DRAFTED,
        quoteId: 'quote-1',
      }),
    );
  });

  it('leaves the thread alone when another sweep claimed it first', async () => {
    const t = setup({ claimed: false });
    await expect(t.service.handle(candidate())).resolves.toBeNull();
    expect(t.quotes.createQuote).not.toHaveBeenCalled();
    expect(t.intakes.update).not.toHaveBeenCalled();
  });

  it('skips the mail when the switch is off', async () => {
    const t = setup({ autoDraft: false });
    await t.service.handle(candidate());
    expect(savedStatus(t.intakes).status).toBe(RfqIntakeStatus.SKIPPED);
    expect(t.rfqCosting.draftFromText).not.toHaveBeenCalled();
  });

  it('skips the mail when the organisation has no AI set up', async () => {
    const t = setup({ aiConfigured: false });
    await t.service.handle(candidate());
    expect(savedStatus(t.intakes).status).toBe(RfqIntakeStatus.SKIPPED);
  });

  it("never drafts from the shop's own mail or a no-reply sender", async () => {
    for (const fromEmail of ['sales@shop.ae', 'no-reply@courier.com']) {
      const t = setup({ fromEmail });
      await t.service.handle(candidate());
      expect(savedStatus(t.intakes).status).toBe(RfqIntakeStatus.NOT_RFQ);
      expect(t.ai.generateStructured).not.toHaveBeenCalled();
    }
  });

  it('asks the AI check about mail the words do not settle, and stops when it says no', async () => {
    const t = setup({
      subject: 'Hello',
      body: 'Our new catalogue is attached for your reference.',
      check: {
        is_rfq: false,
        confidence: 0.95,
        reason: 'a supplier catalogue',
      },
    });
    await t.service.handle(candidate());
    expect(t.ai.generateStructured).toHaveBeenCalledWith(
      'email.rfq_check',
      expect.objectContaining({ schemaName: 'rfq_check', effort: 'low' }),
      { organizationId: TENANT },
    );
    expect(savedStatus(t.intakes)).toMatchObject({
      status: RfqIntakeStatus.NOT_RFQ,
      reason: 'a supplier catalogue',
    });
    expect(t.quotes.createQuote).not.toHaveBeenCalled();
  });

  it('does not draft when the AI check is unsure', async () => {
    const t = setup({
      subject: 'Hi',
      body: 'Can we talk tomorrow?',
      check: { is_rfq: true, confidence: 0.4, reason: 'maybe' },
    });
    await t.service.handle(candidate());
    expect(savedStatus(t.intakes).status).toBe(RfqIntakeStatus.NOT_RFQ);
  });

  it('drafts from an Arabic request once the AI check agrees', async () => {
    const t = setup({
      subject: 'طلب',
      body: 'نرجو إرسال عرض سعر لعدد ٥٠٠ علبة',
    });
    await t.service.handle(candidate());
    const text = t.ai.generateStructured.mock.calls[0][1].messages[0]
      .content as string;
    expect(text).toContain('Arabic words for a price');
    expect(savedStatus(t.intakes).status).toBe(RfqIntakeStatus.DRAFTED);
  });

  it('reads an attached PDF with the request', async () => {
    const t = setup({
      attachments: [
        {
          id: 'att-1',
          mimeType: 'application/pdf',
          sizeBytes: 2048,
          filename: 'rfq.pdf',
        },
      ],
    });
    await t.service.handle(candidate());
    expect(t.email.fetchAttachmentForSystem).toHaveBeenCalledWith(
      TENANT,
      'att-1',
    );
    expect(t.rfqCosting.draftFromDocument).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({
        type: 'document',
        mimeType: 'application/pdf',
      }),
      expect.stringContaining('rigid boxes'),
    );
    expect(t.rfqCosting.draftFromText).not.toHaveBeenCalled();
  });

  it('does not send a file that is too big', async () => {
    const t = setup({
      attachments: [
        {
          id: 'att-1',
          mimeType: 'application/pdf',
          sizeBytes: 9 * 1024 * 1024,
          filename: 'big.pdf',
        },
      ],
    });
    await t.service.handle(candidate());
    expect(t.email.fetchAttachmentForSystem).not.toHaveBeenCalled();
    expect(t.rfqCosting.draftFromText).toHaveBeenCalled();
  });

  it('records NO_ITEMS when nothing could be read from the request', async () => {
    const t = setup({ lines: [] });
    await t.service.handle(candidate());
    expect(savedStatus(t.intakes).status).toBe(RfqIntakeStatus.NO_ITEMS);
    expect(t.quotes.createQuote).not.toHaveBeenCalled();
  });

  it('counts questions on the main lines in the notice, not on options', async () => {
    const t = setup({
      lines: [
        pricedLine({ questions: ['Which board?'] }),
        pricedLine({ alternativeOf: 0, questions: ['Which ribbon?'] }),
      ],
    });
    await t.service.handle(candidate());
    const notice = t.notices.notify.mock.calls[0][2] as { body: string };
    expect(notice.body).toContain('1 item, 1 with a question');
  });

  it('marks a passing failure to be tried again, and a lasting one not', async () => {
    const passing = setup();
    passing.rfqCosting.draftFromText.mockRejectedValue(new Error('timeout'));
    await passing.service.handle(candidate());
    expect(savedStatus(passing.intakes)).toMatchObject({
      status: RfqIntakeStatus.FAILED,
      reason: 'retry: timeout',
    });

    const lasting = setup();
    lasting.rfqCosting.draftFromText.mockRejectedValue(
      new AiProviderError('schema rejected', false, 400),
    );
    await lasting.service.handle(candidate());
    expect(savedStatus(lasting.intakes).reason).toBe('schema rejected');
  });

  it('stops trying after the last attempt', async () => {
    const t = setup();
    t.dataSource.query.mockImplementation(async (sql: string) =>
      sql.startsWith('UPDATE rfq_intakes')
        ? [[{ id: 'intake-1', attempts: MAX_ATTEMPTS }], 1]
        : [],
    );
    t.rfqCosting.draftFromText.mockRejectedValue(new Error('timeout'));
    await t.service.handle(
      candidate({ intake_id: 'intake-1', attempts: MAX_ATTEMPTS - 1 }),
    );
    expect(savedStatus(t.intakes).reason).toBe('timeout');
  });

  it('sweeps every candidate inside its own organisation', async () => {
    const t = setup();
    t.dataSource.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT')) return [candidate()];
      if (sql.startsWith('INSERT INTO rfq_intakes'))
        return [{ id: 'intake-1', attempts: 1 }];
      return [];
    });
    await expect(
      t.service.sweep(new Date('2026-12-24T09:00:00Z')),
    ).resolves.toBe(1);
    const select = t.dataSource.query.mock.calls[0];
    expect(select[0]).toContain("t.folder = 'INBOX'");
    expect(select[1][0]).toEqual(new Date('2026-12-22T09:00:00Z'));
  });

  describe('a purchase order by email', () => {
    const quote = {
      id: 'quote-7',
      quoteNumber: 'QT-2026-0007',
      status: 'AWAITING_APPROVAL',
      customerName: 'Client LLC',
      currency: 'AED',
      subtotalAmount: 8500,
      totalAmount: 8925,
      items: [
        {
          id: 'l1',
          type: 'product',
          description: 'Rigid box gold foil',
          quantity: 1000,
          unitPrice: 8.5,
          subtotal: 8500,
        },
      ],
    };
    const reading = (overrides: Record<string, unknown> = {}) => ({
      is_purchase_order: true,
      po_number: 'PO-5512',
      po_date: '2026-12-23',
      customer_name: 'Client LLC',
      quote_number: 'QT-2026-0007',
      currency: 'AED',
      lines: [
        {
          description: 'Rigid box gold foil',
          quantity: 1000,
          unit_price: 8.5,
          line_total: 8500,
        },
      ],
      subtotal: 8500,
      tax: 425,
      total: 8925,
      delivery_date: '2027-01-20',
      payment_terms: null,
      ...overrides,
    });
    const poMail = {
      subject: 'PO-5512 for your quotation QT-2026-0007',
      body: 'Please find our purchase order attached against your quotation.',
      check: {
        is_rfq: false,
        is_purchase_order: true,
        confidence: 0.9,
        reason: 'a PO',
      } as never,
    };

    it('checks the PO against its quote and asks YES to raise the order', async () => {
      const t = setup({ ...poMail, poReading: reading(), quote });
      await t.service.handle(candidate());

      // RFQ-like words, but the PO words send it to the AI check first.
      expect(t.ai.generateStructured).toHaveBeenCalled();
      expect(t.quotes.createQuote).not.toHaveBeenCalled();
      expect(t.quotes.findQuoteByNumber).toHaveBeenCalledWith(
        TENANT,
        'QT-2026-0007',
      );
      const [, perms, notice, prompt] = t.notices.notify.mock.calls[0];
      expect(perms).toEqual([PERMISSIONS.SALES_ORDER_UPDATE]);
      expect(notice).toMatchObject({
        type: 'PO_CHECKED',
        title: expect.stringContaining('matches quote QT-2026-0007'),
        link: '/quotes/quote-7',
      });
      expect(prompt).toMatchObject({
        skillName: 'sales_order.from_document',
        resolved: expect.objectContaining({
          mode: 'MATCHED_QUOTE',
          quoteId: 'quote-7',
          customerPoNumber: 'PO-5512',
          differences: [],
        }),
        ask: expect.stringContaining('Reply YES'),
      });
      expect(savedStatus(t.intakes).status).toBe(RfqIntakeStatus.PO_CHECKED);
    });

    it('lists the differences in the notice', async () => {
      const t = setup({
        ...poMail,
        poReading: reading({
          lines: [
            {
              description: 'Rigid box gold foil',
              quantity: 1200,
              unit_price: 8.5,
              line_total: 10200,
            },
          ],
          subtotal: 10200,
          total: 10710,
        }),
        quote,
      });
      await t.service.handle(candidate());
      const notice = t.notices.notify.mock.calls[0][2] as {
        title: string;
        body: string;
      };
      expect(notice.title).toContain('differs from quote');
      expect(notice.body).toContain('the PO orders 1200; the quote has 1000');
    });

    it('raises nothing for a quote that is no longer open', async () => {
      const t = setup({
        ...poMail,
        poReading: reading(),
        quote,
        existingOrder: { id: 'so-1', orderNumber: 'SO-1', status: 'CONFIRMED' },
      });
      await t.service.handle(candidate());
      const [, , notice, prompt] = t.notices.notify.mock.calls[0];
      expect(prompt).toBeUndefined();
      expect((notice as { body: string }).body).toContain('no longer open');
    });

    it('says so when no open quote fits', async () => {
      const t = setup({
        ...poMail,
        poReading: reading({ quote_number: null }),
        quote: null,
      });
      await t.service.handle(candidate());
      const [, , notice, prompt] = t.notices.notify.mock.calls[0];
      expect(prompt).toBeUndefined();
      expect((notice as { title: string }).title).toContain(
        'no open quote found',
      );
      expect(savedStatus(t.intakes).status).toBe(RfqIntakeStatus.PO_CHECKED);
    });

    it('reads a PO typed into the email when nothing is attached', async () => {
      const t = setup({ ...poMail, poReading: reading(), quote });
      await t.service.handle(candidate());
      expect(t.poReader.read).toHaveBeenCalledWith(
        TENANT,
        null,
        expect.stringContaining('purchase order'),
      );
    });
  });
});
