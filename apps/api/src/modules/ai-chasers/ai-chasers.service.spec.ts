import { PERMISSIONS } from '@saas/shared';
import { ChaserStatus } from './entities/ai-chaser.entity';
import {
  AiChasersService,
  DAILY_LIMIT,
  invoiceBalance,
  invoiceStage,
  quoteStage,
} from './ai-chasers.service';

const TENANT = '11111111-1111-1111-1111-111111111111';
const NOW = new Date('2026-12-24T05:30:00Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);

function quote(overrides: Record<string, unknown> = {}) {
  return {
    id: 'quote-1',
    tenantId: TENANT,
    quoteNumber: 'QT-2026-0010',
    title: 'Gift boxes',
    customerName: 'Client LLC',
    customerEmail: 'Buyer@Client.ae',
    totalAmount: 9975,
    currency: 'AED',
    lastSentAt: daysAgo(8),
    acceptanceExpiresAt: new Date(NOW.getTime() + 20 * DAY),
    acceptedAt: null,
    customerResponse: null,
    supersededAt: null,
    ...overrides,
  };
}

function invoice(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-1',
    tenantId: TENANT,
    invoiceNumber: 'INV-0099',
    customerName: 'Late Payer LLC',
    customerEmail: 'ap@latepayer.ae',
    amount: 5000,
    paidAmount: 1000,
    creditedAmount: 0,
    refundedAmount: 0,
    currency: 'AED',
    status: 'PARTIALLY_PAID',
    dueDate: daysAgo(15),
    sentAt: daysAgo(45),
    issuedAt: daysAgo(45),
    ...overrides,
  };
}

function setup(
  options: {
    quotes?: Record<string, unknown>[];
    invoices?: Record<string, unknown>[];
    earlier?: Record<string, unknown>[];
    customerWrote?: boolean;
    aiConfigured?: boolean;
    claim?: boolean;
    chaser?: Record<string, unknown> | null;
  } = {},
) {
  let next = 0;
  const dataSource = {
    query: jest.fn(async () =>
      options.claim === false ? [] : [{ id: `chaser-${++next}` }],
    ),
  };
  const chasers = {
    find: jest.fn().mockResolvedValue(options.earlier ?? []),
    findOne: jest.fn().mockResolvedValue(options.chaser ?? null),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    delete: jest.fn().mockResolvedValue({ affected: 0 }),
  };
  const quotes = {
    find: jest.fn().mockResolvedValue(options.quotes ?? []),
    findOne: jest.fn().mockResolvedValue((options.quotes ?? [quote()])[0]),
  };
  const invoices = {
    find: jest.fn().mockResolvedValue(options.invoices ?? []),
    findOne: jest.fn().mockResolvedValue((options.invoices ?? [invoice()])[0]),
  };
  const messageQuery = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(options.customerWrote ? 1 : 0),
  };
  const messages = { createQueryBuilder: jest.fn(() => messageQuery) };
  const organizations = {
    find: jest.fn().mockResolvedValue([{ id: TENANT }]),
    findOne: jest
      .fn()
      .mockResolvedValue({ id: TENANT, name: 'Habllen Packaging' }),
  };
  const tenantContext = {
    runAsSystem: jest.fn((fn: () => Promise<unknown>) => fn()),
    runWithTenant: jest.fn((_t: string, fn: () => Promise<unknown>) => fn()),
  };
  const ai = {
    isConfigured: jest.fn().mockResolvedValue(options.aiConfigured ?? true),
    generateStructured: jest.fn().mockResolvedValue({
      data: {
        subject: 'Following up on QT-2026-0010',
        body: 'Hi Client LLC,\n\nJust checking in on our quote.\n\nHabllen Packaging',
      },
      model: 'openai/gpt-5-mini',
    }),
  };
  const mail = { sendMail: jest.fn().mockResolvedValue(undefined) };
  const notices = { notify: jest.fn().mockResolvedValue({ bell: 1, chat: 1 }) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new AiChasersService(
    dataSource as never,
    chasers as never,
    quotes as never,
    invoices as never,
    messages as never,
    organizations as never,
    tenantContext as never,
    ai as never,
    mail as never,
    notices as never,
    audit as never,
  );
  return {
    service,
    dataSource,
    chasers,
    quotes,
    invoices,
    ai,
    mail,
    notices,
    audit,
    messageQuery,
  };
}

describe('follow-up steps', () => {
  it('steps quotes up after three days, a week and two weeks', () => {
    expect(quoteStage(2, 500)).toBe(0);
    expect(quoteStage(3, 500)).toBe(1);
    expect(quoteStage(7, 500)).toBe(2);
    expect(quoteStage(14, 500)).toBe(3);
  });

  it('chases a quote early when its link runs out within three days', () => {
    expect(quoteStage(1, 48)).toBe(1);
    expect(quoteStage(0, 48)).toBe(0);
  });

  it('steps invoices up from the first day, two weeks and a month overdue', () => {
    expect(invoiceStage(0)).toBe(0);
    expect(invoiceStage(1)).toBe(1);
    expect(invoiceStage(14)).toBe(2);
    expect(invoiceStage(30)).toBe(3);
  });

  it('works out what is still owed', () => {
    expect(
      invoiceBalance({
        amount: 5000,
        paidAmount: 1000,
        creditedAmount: 500,
        refundedAmount: 100,
      }),
    ).toBe(3600);
  });
});

describe('AiChasersService.draftForTenant', () => {
  it('drafts the second follow-up for a quote sent eight days ago and asks YES to send it', async () => {
    const t = setup({ quotes: [quote()] });
    await expect(t.service.draftForTenant(TENANT, NOW)).resolves.toBe(1);

    const [, payload] = t.ai.generateStructured.mock.calls[0];
    expect(t.ai.generateStructured.mock.calls[0][0]).toBe('sales.chaser_draft');
    expect(payload.messages[0].content).toContain('"reminder": "2 of 3"');
    expect(payload.messages[0].content).toContain('Habllen Packaging');
    expect(t.chasers.update).toHaveBeenCalledWith(
      { id: 'chaser-1', tenantId: TENANT },
      expect.objectContaining({
        status: ChaserStatus.DRAFTED,
        subject: 'Following up on QT-2026-0010',
      }),
    );
    const [, perms, notice, prompt] = t.notices.notify.mock.calls[0];
    expect(perms).toEqual([PERMISSIONS.QUOTE_UPDATE]);
    expect(notice).toMatchObject({
      type: 'CHASER_READY',
      link: '/quotes/quote-1',
      body: expect.stringContaining('To: buyer@client.ae'),
    });
    expect(prompt).toMatchObject({
      skillName: 'chaser.send',
      resolved: { chaserId: 'chaser-1', toEmail: 'buyer@client.ae' },
      ask: 'Reply YES to send it to buyer@client.ae, or NO to leave it.',
    });
    expect(t.mail.sendMail).not.toHaveBeenCalled();
  });

  it('drafts an overdue reminder for what is still owed, for people who manage invoices', async () => {
    const t = setup({ invoices: [invoice()] });
    await t.service.draftForTenant(TENANT, NOW);
    const content = t.ai.generateStructured.mock.calls[0][1].messages[0]
      .content as string;
    expect(content).toContain('4,000.00 AED');
    expect(content).toContain('"reminder": "2 of 3"');
    expect(t.notices.notify.mock.calls[0][1]).toEqual([
      PERMISSIONS.INVOICE_MANAGE,
    ]);
  });

  it('skips a paid invoice', async () => {
    const t = setup({ invoices: [invoice({ paidAmount: 5000 })] });
    await expect(t.service.draftForTenant(TENANT, NOW)).resolves.toBe(0);
  });

  it('stops once the customer has written back', async () => {
    const t = setup({ quotes: [quote()], customerWrote: true });
    await expect(t.service.draftForTenant(TENANT, NOW)).resolves.toBe(0);
    expect(t.ai.generateStructured).not.toHaveBeenCalled();
  });

  it('never drafts the same step twice', async () => {
    const t = setup({
      quotes: [quote()],
      earlier: [
        { id: 'old', stage: 2, status: ChaserStatus.SENT, sentAt: daysAgo(1) },
      ],
    });
    await expect(t.service.draftForTenant(TENANT, NOW)).resolves.toBe(0);
  });

  it('replaces an earlier step nobody sent', async () => {
    const t = setup({
      quotes: [quote()],
      earlier: [
        { id: 'old', stage: 1, status: ChaserStatus.DRAFTED, sentAt: null },
      ],
    });
    await t.service.draftForTenant(TENANT, NOW);
    expect(t.chasers.update).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        status: ChaserStatus.DRAFTED,
      }),
      { status: ChaserStatus.STOPPED, reason: 'replaced by a later follow-up' },
    );
  });

  it('leaves the step free when the draft fails, so tomorrow tries again', async () => {
    const t = setup({ quotes: [quote()] });
    t.ai.generateStructured.mockRejectedValue(new Error('provider down'));
    await expect(t.service.draftForTenant(TENANT, NOW)).resolves.toBe(0);
    expect(t.chasers.delete).toHaveBeenCalledWith({
      id: 'chaser-1',
      tenantId: TENANT,
    });
    expect(t.notices.notify).not.toHaveBeenCalled();
  });

  it('does nothing without AI set up', async () => {
    const t = setup({ quotes: [quote()], aiConfigured: false });
    await expect(t.service.draftForTenant(TENANT, NOW)).resolves.toBe(0);
    expect(t.quotes.find).not.toHaveBeenCalled();
  });

  it('drafts at most a set number a day', async () => {
    const many = Array.from({ length: DAILY_LIMIT + 5 }, (_, i) =>
      quote({ id: `q-${i}` }),
    );
    const t = setup({ quotes: many });
    await expect(t.service.draftForTenant(TENANT, NOW)).resolves.toBe(
      DAILY_LIMIT,
    );
  });
});

describe('AiChasersService.send', () => {
  const drafted = (overrides: Record<string, unknown> = {}) => ({
    id: 'chaser-1',
    tenantId: TENANT,
    subjectType: 'INVOICE',
    subjectId: 'inv-1',
    stage: 2,
    status: ChaserStatus.DRAFTED,
    toEmail: 'ap@latepayer.ae',
    subject: 'Invoice INV-0099',
    body: 'Hi,\n\nA reminder <please>.\n\nHabllen Packaging',
    model: 'm',
    createdAt: daysAgo(1),
    ...overrides,
  });

  it('sends the draft as written and records who sent it', async () => {
    const t = setup({ chaser: drafted(), invoices: [invoice()] });
    const outcome = await t.service.send(TENANT, 'chaser-1', 'user-1');
    expect(t.mail.sendMail).toHaveBeenCalledWith({
      to: 'ap@latepayer.ae',
      subject: 'Invoice INV-0099',
      text: 'Hi,\n\nA reminder <please>.\n\nHabllen Packaging',
      html: '<p>Hi,</p><p>A reminder &lt;please&gt;.</p><p>Habllen Packaging</p>',
    });
    expect(t.chasers.update).toHaveBeenLastCalledWith(
      { id: 'chaser-1', tenantId: TENANT },
      expect.objectContaining({ status: ChaserStatus.SENT, sentBy: 'user-1' }),
    );
    expect(t.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ai_chaser.send',
        actorId: 'user-1',
        origin: 'AI_DRAFTED',
      }),
    );
    expect(outcome.reply).toBe('Sent the follow-up to ap@latepayer.ae.');
  });

  it('does not send a reminder for an invoice paid since it was drafted', async () => {
    const t = setup({
      chaser: drafted(),
      invoices: [invoice({ paidAmount: 5000, status: 'PAID' })],
    });
    const outcome = await t.service.send(TENANT, 'chaser-1', 'user-1');
    expect(t.mail.sendMail).not.toHaveBeenCalled();
    expect(outcome.reply).toContain('I did not send it');
    expect(t.chasers.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'chaser-1' }),
      expect.objectContaining({ status: ChaserStatus.STOPPED }),
    );
  });

  it('does not chase a quote the customer has accepted', async () => {
    const t = setup({
      chaser: drafted({ subjectType: 'QUOTE', subjectId: 'quote-1' }),
      quotes: [quote({ acceptedAt: daysAgo(0) })],
    });
    const outcome = await t.service.send(TENANT, 'chaser-1', 'user-1');
    expect(outcome.reply).toContain('was accepted');
    expect(t.mail.sendMail).not.toHaveBeenCalled();
  });

  it('sends once when two people say YES', async () => {
    const t = setup({ chaser: drafted({ status: ChaserStatus.SENT }) });
    const outcome = await t.service.send(TENANT, 'chaser-1', 'user-2');
    expect(t.mail.sendMail).not.toHaveBeenCalled();
    expect(outcome.reply).toContain('already went');
  });

  it('puts the draft back when the mail fails', async () => {
    const t = setup({ chaser: drafted(), invoices: [invoice()] });
    t.mail.sendMail.mockRejectedValue(new Error('smtp down'));
    await expect(t.service.send(TENANT, 'chaser-1', 'user-1')).rejects.toThrow(
      'smtp down',
    );
    expect(t.chasers.update).toHaveBeenLastCalledWith(
      { id: 'chaser-1', tenantId: TENANT },
      { status: ChaserStatus.DRAFTED },
    );
  });

  it('names the permission each kind needs', async () => {
    const t = setup({ chaser: drafted() });
    await expect(t.service.permissionFor(TENANT, 'chaser-1')).resolves.toBe(
      PERMISSIONS.INVOICE_MANAGE,
    );
  });
});
