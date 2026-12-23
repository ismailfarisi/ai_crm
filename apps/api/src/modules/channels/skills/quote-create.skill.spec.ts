import {
  CHANNEL_SKILLS,
  DEFAULT_QUOTING_PLAYBOOK,
  PERMISSIONS,
} from '@saas/shared';
import { QuoteCreateSkill } from './quote-create.skill';
import type { QuotesService } from '../../quotes/quotes.service';
import type { ContactsService } from '../../contacts/contacts.service';
import type { SkillContext } from './skill.types';

describe('QuoteCreateSkill', () => {
  let quotesService: jest.Mocked<Partial<QuotesService>>;
  let contactsService: jest.Mocked<Partial<ContactsService>>;
  let skill: QuoteCreateSkill;

  const ctx: SkillContext = {
    organizationId: 'org-uuid-1',
    userId: 'user-uuid-1',
    provider: 'TELEGRAM' as any,
    senderIdentifier: '1489789983',
    permissions: [PERMISSIONS.QUOTE_CREATE],
    message:
      'create a quote for Acme Corp: 5 Laptops at 1200 and 10 Mice at 25',
  };

  beforeEach(() => {
    quotesService = {
      createQuote: jest.fn(),
      newQuoteDefaults: jest.fn().mockResolvedValue({
        customerName: null,
        customerEmail: null,
        paymentTerms: null,
        currency: 'AED',
      }),
    };
    contactsService = {
      findOrCreateForChannel: jest.fn(),
    };
    skill = new QuoteCreateSkill(
      quotesService as unknown as QuotesService,
      contactsService as unknown as ContactsService,
    );
  });

  it('has the correct name and permissions', () => {
    expect(skill.name).toBe(CHANNEL_SKILLS.QUOTE_CREATE);
    expect(skill.requiredPermissions).toEqual([PERMISSIONS.QUOTE_CREATE]);
  });

  it('asks for customer if customerQuery is missing', async () => {
    const res = await skill.resolve(
      {
        lines: [{ itemQuery: 'Laptops', qty: 5, unitPrice: 1200 }],
      },
      ctx,
    );
    expect(res.kind).toBe('question');
    if (res.kind === 'question') {
      expect(res.question.toLowerCase()).toContain('customer');
    }
  });

  it('asks for items if lines are missing or empty', async () => {
    const res = await skill.resolve(
      {
        customerQuery: 'Acme Corp',
        lines: [],
      },
      ctx,
    );
    expect(res.kind).toBe('question');
    if (res.kind === 'question') {
      expect(res.question.toLowerCase()).toContain('items');
    }
  });

  it('resolves when customer and line items are provided', async () => {
    const res = await skill.resolve(
      {
        customerQuery: 'Acme Corp',
        title: 'Office Hardware',
        lines: [
          { itemQuery: 'Laptop', qty: 5, unitPrice: 1200 },
          { itemQuery: 'Mouse', qty: 10, unitPrice: 25 },
        ],
      },
      ctx,
    );

    expect(res.kind).toBe('resolved');
    if (res.kind === 'resolved') {
      expect(res.value.customerName).toBe('Acme Corp');
      expect(res.value.title).toBe('Office Hardware');
      expect(res.value.lines).toHaveLength(2);
      expect(res.value.lines[0]).toEqual({
        description: 'Laptop',
        quantity: 5,
        unitPrice: 1200,
        subtotal: 6000,
      });
      expect(res.value.lines[1]).toEqual({
        description: 'Mouse',
        quantity: 10,
        unitPrice: 25,
        subtotal: 250,
      });
      expect(res.value.totalAmount).toBe(6250);
    }
  });

  it('generates a detailed preview stating lines, total, and confirmation prompt', async () => {
    const previewText = await skill.preview({
      customerName: 'Acme Corp',
      title: 'Office Hardware',
      currency: 'USD',
      lines: [
        {
          description: 'Laptop',
          quantity: 5,
          unitPrice: 1200,
          subtotal: 6000,
        },
        { description: 'Mouse', quantity: 10, unitPrice: 25, subtotal: 250 },
      ],
      totalAmount: 6250,
    });

    expect(previewText).toContain('Acme Corp');
    expect(previewText).toContain('Laptop');
    expect(previewText).toContain('Mouse');
    expect(previewText).toContain('6250');
    expect(previewText.toLowerCase()).toContain('yes');
  });

  it('executes quote creation via QuotesService and returns outcome', async () => {
    quotesService.createQuote = jest.fn().mockResolvedValue({
      id: 'quote-uuid-99',
      quoteNumber: 'QT-2026-0042',
      customerName: 'Acme Corp',
      totalAmount: 6250,
      currency: 'USD',
    } as any);

    const outcome = await skill.execute(
      {
        customerName: 'Acme Corp',
        title: 'Office Hardware',
        currency: 'USD',
        lines: [
          {
            description: 'Laptop',
            quantity: 5,
            unitPrice: 1200,
            subtotal: 6000,
          },
          { description: 'Mouse', quantity: 10, unitPrice: 25, subtotal: 250 },
        ],
        totalAmount: 6250,
      },
      ctx,
    );

    expect(quotesService.createQuote).toHaveBeenCalledWith(
      'org-uuid-1',
      expect.objectContaining({
        customerName: 'Acme Corp',
        title: 'Office Hardware',
        items: expect.arrayContaining([
          expect.objectContaining({
            description: 'Laptop',
            quantity: 5,
            unitPrice: 1200,
          }),
          expect.objectContaining({
            description: 'Mouse',
            quantity: 10,
            unitPrice: 25,
          }),
        ]),
      }),
    );

    expect(outcome.resultType).toBe('QUOTE');
    expect(outcome.resultId).toBe('quote-uuid-99');
    expect(outcome.reply).toContain('QT-2026-0042');
  });

  // Chat quotes never linked the customer record, and fell back to USD.
  describe('the customer record', () => {
    const lookup = {
      matchByName: jest.fn(),
      ownedToolingIds: jest.fn().mockResolvedValue([]),
    };
    const linked = (rfq?: unknown) =>
      new QuoteCreateSkill(
        quotesService as unknown as QuotesService,
        contactsService as unknown as ContactsService,
        rfq as any,
        lookup,
      );
    const slots = {
      customerQuery: 'example gifts',
      lines: [{ itemQuery: 'Design', qty: 1, unitPrice: 100 }],
    };

    beforeEach(() => {
      lookup.matchByName.mockReset();
      lookup.ownedToolingIds.mockReset().mockResolvedValue([]);
    });

    it('links the one customer the name matches', async () => {
      lookup.matchByName.mockResolvedValue([
        {
          id: 'cust-1',
          companyName: 'Example Gifts LLC',
          email: 'buyer@example.test',
        },
      ]);
      const res = await linked().resolve(slots, ctx);
      expect(res).toMatchObject({
        kind: 'resolved',
        value: {
          customerId: 'cust-1',
          customerName: 'Example Gifts LLC',
          customerEmail: 'buyer@example.test',
        },
      });
      expect(quotesService.newQuoteDefaults).toHaveBeenCalledWith(
        'org-uuid-1',
        'cust-1',
      );

      quotesService.createQuote = jest.fn().mockResolvedValue({
        id: 'q1',
        quoteNumber: 'QT-1',
        customerName: 'Example Gifts LLC',
        totalAmount: 100,
        currency: 'AED',
      } as any);
      if (res.kind === 'resolved') await linked().execute(res.value, ctx);
      expect(quotesService.createQuote).toHaveBeenCalledWith(
        'org-uuid-1',
        expect.objectContaining({
          customerId: 'cust-1',
          customerEmail: 'buyer@example.test',
        }),
      );
    });

    it('asks which customer when the name matches several', async () => {
      lookup.matchByName.mockResolvedValue([
        { id: 'c1', companyName: 'Example Gifts LLC', email: null },
        { id: 'c2', companyName: 'Example Gifts Trading', email: null },
      ]);
      const res = await linked().resolve(slots, ctx);
      expect(res).toMatchObject({
        kind: 'question',
        question: expect.stringContaining('Example Gifts Trading'),
      });
    });

    it('keeps the free name, in the organisation currency, when nothing matches', async () => {
      lookup.matchByName.mockResolvedValue([]);
      const res = await linked().resolve(slots, ctx);
      expect(res).toMatchObject({
        kind: 'resolved',
        value: { customerName: 'example gifts', currency: 'AED' },
      });
      if (res.kind === 'resolved') expect(res.value.customerId).toBeUndefined();
    });

    it('costs a repeat order with the tooling the customer already owns', async () => {
      lookup.matchByName.mockResolvedValue([
        { id: 'cust-1', companyName: 'Example Gifts LLC', email: null },
      ]);
      lookup.ownedToolingIds.mockResolvedValue([
        '11111111-1111-4111-8111-111111111111',
      ]);
      const rfq = {
        context: jest.fn().mockResolvedValue({
          playbook: DEFAULT_QUOTING_PLAYBOOK,
          benchmarks: [],
        }),
        costItem: jest.fn().mockResolvedValue({
          spec: { description: 'Rigid box' },
          status: 'priced',
          currency: 'AED',
          questions: [],
          assumptions: [],
          warnings: [],
          ruleFlags: [],
          extras: [],
          item: {
            id: 'line_1',
            type: 'product',
            description: 'Rigid box',
            quantity: 500,
            unitPrice: 10,
            subtotal: 5000,
            templateId: 'tmpl-1',
            toolingAlreadyOwned: ['11111111-1111-4111-8111-111111111111'],
          },
        }),
      };
      const res = await linked(rfq).resolve(
        {
          customerQuery: 'Example Gifts',
          lines: [
            {
              itemQuery: 'Rigid box',
              qty: 500,
              packaging: {
                kind: 'rigid_box',
                description: 'Rigid box',
                quantity: 500,
                length_mm: 200,
                width_mm: 150,
                height_mm: 50,
              },
            },
          ],
        },
        ctx,
      );
      expect(rfq.costItem).toHaveBeenCalledWith(
        'org-uuid-1',
        expect.anything(),
        expect.anything(),
        { toolingAlreadyOwned: ['11111111-1111-4111-8111-111111111111'] },
      );
      expect(res).toMatchObject({
        kind: 'resolved',
        value: {
          lines: [
            { toolingAlreadyOwned: ['11111111-1111-4111-8111-111111111111'] },
          ],
        },
      });
    });
  });

  describe('without a stated price', () => {
    const cylinderSpec = {
      kind: 'rigid_cylinder',
      description: 'Rigid cylinder',
      quantity: null,
      diameter_mm: 72,
      height_mm: 128,
      foil: true,
    };
    const rfq = {
      costItem: jest.fn(),
      context: jest.fn().mockResolvedValue({
        playbook: {
          ...DEFAULT_QUOTING_PLAYBOOK,
          houseRules: {
            ...DEFAULT_QUOTING_PLAYBOOK.houseRules,
            noStandaloneMailer: true,
          },
        },
        benchmarks: [],
      }),
    };
    const withRfq = () =>
      new QuoteCreateSkill(
        quotesService as unknown as QuotesService,
        contactsService as unknown as ContactsService,
        rfq as any,
      );

    beforeEach(() => {
      rfq.costItem.mockReset();
      rfq.context.mockClear();
    });

    const pricedAs = (
      description: string,
      currency: string,
      unitPrice: number,
    ) => ({
      spec: { description },
      status: 'priced',
      currency,
      questions: [],
      assumptions: [],
      warnings: [],
      ruleFlags: [],
      extras: [],
      item: {
        id: 'line_1',
        type: 'product',
        description,
        quantity: 500,
        unitPrice,
        subtotal: 500 * unitPrice,
        templateId: `tmpl-${currency}`,
      },
    });
    const mailerSpec = {
      kind: 'shipping_mailer',
      description: 'E-flute mailer',
      quantity: 500,
      length_mm: 200,
      width_mm: 150,
      height_mm: 60,
    };
    const boxSpec = {
      kind: 'rigid_box',
      description: 'Rigid box',
      quantity: 500,
      length_mm: 200,
      width_mm: 150,
      height_mm: 50,
    };

    it.each([0.4, 1.5])(
      'asks for whole packaging pieces at %s',
      async (qty) => {
        const res = await withRfq().resolve(
          {
            customerQuery: 'Acme',
            lines: [
              { itemQuery: 'Rigid cylinder', qty, packaging: cylinderSpec },
            ],
          },
          ctx,
        );
        expect(res).toMatchObject({
          kind: 'question',
          question: expect.stringContaining('whole pieces'),
        });
        expect(rfq.costItem).not.toHaveBeenCalled();
      },
    );

    it('preserves fractional service quantities and totals', async () => {
      const res = await skill.resolve(
        {
          customerQuery: 'Acme',
          lines: [{ itemQuery: 'Consulting hours', qty: 1.5, unitPrice: 100 }],
        },
        ctx,
      );
      expect(res).toMatchObject({
        kind: 'resolved',
        value: { totalAmount: 150, lines: [{ quantity: 1.5, subtotal: 150 }] },
      });
    });

    it('asks before combining explicit USD prices with AED costing', async () => {
      rfq.costItem.mockResolvedValue(pricedAs('Rigid box', 'AED', 12));
      const res = await withRfq().resolve(
        {
          customerQuery: 'Acme',
          currency: 'usd',
          lines: [
            { itemQuery: 'Design', qty: 1, unitPrice: 100 },
            { itemQuery: 'Rigid box', qty: 500, packaging: boxSpec },
          ],
        },
        ctx,
      );
      expect(res).toMatchObject({
        kind: 'question',
        question: expect.stringMatching(/AED.*USD/),
      });
    });

    it('counts a box the user priced when it checks the mailer rule', async () => {
      rfq.costItem.mockResolvedValue(pricedAs('E-flute mailer', 'AED', 3));
      const res = await withRfq().resolve(
        {
          customerQuery: 'Lumen',
          lines: [
            {
              itemQuery: 'Rigid box',
              qty: 500,
              unitPrice: 12,
              packaging: boxSpec,
            },
            { itemQuery: 'E-flute mailer', qty: 500, packaging: mailerSpec },
          ],
        },
        ctx,
      );
      expect(res.kind).toBe('resolved');
      if (res.kind === 'resolved') {
        expect(res.value.ruleFlags ?? []).toEqual([]);
        expect(res.value.currency).toBe('AED');
        expect(res.value.notes).toContain('Prices you gave are taken as AED.');
      }
    });

    it('asks for a price instead of mixing two currencies on one quote', async () => {
      rfq.costItem
        .mockResolvedValueOnce(pricedAs('Rigid box', 'AED', 12))
        .mockResolvedValueOnce(pricedAs('E-flute mailer', 'USD', 1));
      const res = await withRfq().resolve(
        {
          customerQuery: 'Lumen',
          lines: [
            { itemQuery: 'Rigid box', qty: 500, packaging: boxSpec },
            { itemQuery: 'E-flute mailer', qty: 500, packaging: mailerSpec },
          ],
        },
        ctx,
      );
      expect(res.kind).toBe('question');
      if (res.kind === 'question') {
        expect(res.question).toContain('costed in USD');
        expect(res.question).toContain('unit price in AED');
      }
    });

    it('asks for a price instead of quoting a plain item at zero', async () => {
      const res = await skill.resolve(
        {
          customerQuery: 'Acme',
          lines: [{ itemQuery: 'Gift bags', qty: 200 }],
        },
        ctx,
      );
      expect(res.kind).toBe('question');
      if (res.kind === 'question') expect(res.question).toContain('unit price');
    });

    it('asks how many instead of assuming one', async () => {
      const res = await skill.resolve(
        {
          customerQuery: 'Acme',
          lines: [{ itemQuery: 'Gift bags', unitPrice: 4 }],
        },
        ctx,
      );
      expect(res.kind).toBe('question');
      if (res.kind === 'question') expect(res.question).toContain('How many');
    });

    it('costs a packaging line with the cost engine', async () => {
      rfq.costItem.mockResolvedValue({
        spec: { description: 'Rigid cylinder' },
        status: 'priced',
        currency: 'AED',
        questions: [],
        assumptions: ['Print priced as "4 colour" (asked for "2 colour").'],
        warnings: [
          'AED 9.50 at 1,000 is below a past quote: Cylinder set (Earlier client, Nov 2026) works out at AED 12 at 1,000.',
        ],
        ruleFlags: [],
        extras: [],
        cheaperOptions: {
          baseUnitPrice: 9.5,
          options: [
            {
              id: 'no-foil',
              label: 'No foil',
              changes: { foil: false },
              unitPrice: 7.5,
              saving: 2,
              savingPct: 21.05,
              leavesCoreMaterial: false,
              removesPlastic: false,
            },
          ],
          combined: null,
        },
        item: {
          id: 'line_1',
          type: 'product',
          description: 'Rigid cylinder (Rigid cylinder, 72 x 128 mm)',
          quantity: 1000,
          unitPrice: 9.5,
          subtotal: 9500,
          uom: 'Units',
          templateId: 'tmpl-cyl',
          templateVersion: 2,
          sku: 'rigid-cylinder',
          parameters: { diameter_mm: 72, height_mm: 128, foil: true },
          cost: { unitCost: 6.2, totalCost: 6200, source: 'COMPUTED' },
        },
      });
      const res = await withRfq().resolve(
        {
          customerQuery: 'Lumen Botanicals',
          currency: 'USD',
          lines: [
            { itemQuery: 'Rigid cylinder', qty: 1000, packaging: cylinderSpec },
          ],
        },
        {
          ...ctx,
          permissions: [PERMISSIONS.QUOTE_CREATE, PERMISSIONS.QUOTE_VIEW_COST],
        },
      );

      expect(rfq.costItem).toHaveBeenCalledWith(
        'org-uuid-1',
        expect.objectContaining({ kind: 'rigid_cylinder', quantity: 1000 }),
        expect.objectContaining({ benchmarks: [] }),
      );
      expect(rfq.context).toHaveBeenCalledTimes(1);
      expect(res.kind).toBe('resolved');
      if (res.kind !== 'resolved') return;
      expect(res.value.currency).toBe('AED');
      expect(res.value.totalAmount).toBe(9500);
      expect(res.value.lines[0]).toMatchObject({
        templateId: 'tmpl-cyl',
        unitPrice: 9.5,
        unitCost: 6.2,
      });
      expect(res.value.notes?.join(' ')).toContain('Costed in AED');

      const preview = await skill.preview(res.value);
      expect(preview).toContain('cost 6.20 each, margin 35%');
      expect(preview).toContain('4 colour');
      expect(preview).toContain('Before you send:');
      expect(preview).toContain('below a past quote');
      expect(preview).toContain('No foil, AED 7.50 each');

      quotesService.createQuote = jest.fn().mockResolvedValue({
        id: 'q1',
        quoteNumber: 'QT-1',
        customerName: 'Lumen Botanicals',
        totalAmount: 9500,
        currency: 'AED',
      } as any);
      await withRfq().execute(res.value, ctx);
      expect(quotesService.createQuote).toHaveBeenCalledWith(
        'org-uuid-1',
        expect.objectContaining({
          currency: 'AED',
          items: [
            expect.objectContaining({
              templateId: 'tmpl-cyl',
              templateVersion: 2,
              parameters: { diameter_mm: 72, height_mm: 128, foil: true },
            }),
          ],
          termsAndConditions: expect.stringContaining('50% advance'),
          reviewNotes: expect.stringContaining('below a past quote'),
        }),
      );
    });

    it('adds the tooling line for a die charged in full on the first order', async () => {
      rfq.costItem.mockResolvedValue({
        spec: { description: 'Rigid cylinder' },
        status: 'priced',
        currency: 'AED',
        questions: [],
        assumptions: [],
        warnings: [],
        ruleFlags: [],
        extras: [],
        item: {
          id: 'line_1',
          type: 'product',
          description: 'Rigid cylinder (72 x 128 mm)',
          quantity: 1000,
          unitPrice: 9.5,
          subtotal: 9500,
          uom: 'Units',
          templateId: 'tmpl-cyl',
          templateVersion: 2,
          sku: 'rigid-cylinder',
          parameters: { diameter_mm: 72, height_mm: 128, foil: true },
          toolingAlreadyOwned: ['foil-block'],
          cost: { unitCost: 6.2, totalCost: 6200, source: 'COMPUTED' },
        },
        toolingItem: {
          id: 'line_1_tooling',
          type: 'product',
          description: 'Tooling for Rigid cylinder (Cutting die)',
          quantity: 1,
          uom: 'Lot',
          unitPrice: 450,
          discount: 0,
          taxRate: 0,
          subtotal: 450,
          toolingForLineId: 'line_1',
          cost: { unitCost: 300, totalCost: 300, source: 'COMPUTED' },
        },
      });
      const res = await withRfq().resolve(
        {
          customerQuery: 'Acme',
          lines: [
            { itemQuery: 'Rigid cylinder', qty: 1000, packaging: cylinderSpec },
          ],
        },
        {
          ...ctx,
          permissions: [PERMISSIONS.QUOTE_CREATE, PERMISSIONS.QUOTE_VIEW_COST],
        },
      );

      expect(res.kind).toBe('resolved');
      if (res.kind !== 'resolved') return;
      expect(res.value.lines).toHaveLength(2);
      expect(res.value.lines[1]).toMatchObject({
        description: 'Tooling for Rigid cylinder (Cutting die)',
        quantity: 1,
        unitPrice: 450,
        subtotal: 450,
        uom: 'Lot',
        toolingForLine: 0,
      });
      expect(res.value.totalAmount).toBe(9950);
      const preview = await skill.preview(res.value);
      expect(preview).toContain('1 × Tooling for Rigid cylinder');
      expect(preview).toContain('Total: 9950.00 AED');

      quotesService.createQuote = jest.fn().mockResolvedValue({
        id: 'q1',
        quoteNumber: 'QT-1',
        customerName: 'Acme',
        totalAmount: 9950,
        currency: 'AED',
      } as any);
      await withRfq().execute(res.value, ctx);
      const items = (quotesService.createQuote as jest.Mock).mock.calls[0][1]
        .items;
      expect(items).toHaveLength(2);
      expect(items[0]).toMatchObject({
        id: 'line-1',
        templateId: 'tmpl-cyl',
        toolingAlreadyOwned: ['foil-block'],
      });
      expect(items[1]).toMatchObject({
        id: 'line-2',
        type: 'product',
        quantity: 1,
        unitPrice: 450,
        uom: 'Lot',
        toolingForLineId: 'line-1',
      });
      expect(items[1].templateId).toBeUndefined();
    });

    it('keeps past prices and cheaper builds from someone who may not see cost', async () => {
      rfq.costItem.mockResolvedValue({
        spec: { description: 'Mailer box' },
        status: 'priced',
        currency: 'AED',
        questions: [],
        assumptions: [],
        warnings: ['AED 3 at 1,000 is below a past quote.'],
        ruleFlags: [],
        extras: [],
        item: {
          id: 'line_1',
          type: 'product',
          description: 'Mailer box',
          quantity: 1000,
          unitPrice: 3,
          subtotal: 3000,
          templateId: 'tmpl-mailer',
        },
      });
      const res = await withRfq().resolve(
        {
          customerQuery: 'Acme',
          lines: [
            {
              itemQuery: 'Mailer box',
              qty: 1000,
              packaging: {
                kind: 'shipping_mailer',
                description: 'Mailer box',
                length_mm: 200,
                width_mm: 150,
                height_mm: 80,
              },
            },
          ],
        },
        ctx,
      );
      expect(res.kind).toBe('resolved');
      if (res.kind !== 'resolved') return;
      expect(res.value.review).toBeUndefined();
      // The house rule is for everyone who quotes.
      expect(res.value.ruleFlags?.join(' ')).toMatch(/mailer/i);
      const preview = await skill.preview(res.value);
      expect(preview).toContain('House rules:');
      expect(preview).not.toContain('past quote');
    });

    it('hides cost from someone who may not see it', async () => {
      const preview = await skill.preview({
        customerName: 'X',
        title: 'T',
        currency: 'AED',
        lines: [
          {
            description: 'Cyl',
            quantity: 10,
            unitPrice: 9,
            subtotal: 90,
            templateId: 't',
            unitCost: 6,
          },
        ],
        totalAmount: 90,
        showCost: false,
      });
      expect(preview).not.toContain('cost 6');
    });

    it('asks how many when the request has no quantity, with prices for common runs', async () => {
      rfq.costItem.mockResolvedValue({
        spec: { description: 'Rigid cylinder' },
        warnings: [],
        ruleFlags: [],
        extras: [],
        status: 'needs_info',
        currency: 'AED',
        questions: ['How many "Rigid cylinder" does the customer need?'],
        assumptions: [],
        indicative: [
          {
            quantity: 500,
            unitPrice: 12.4,
            totalPrice: 6200,
            unitCost: 8,
            marginPct: 35,
          },
          {
            quantity: 1000,
            unitPrice: 9.5,
            totalPrice: 9500,
            unitCost: 6.2,
            marginPct: 35,
          },
        ],
      });
      const res = await withRfq().resolve(
        {
          customerQuery: 'Lumen Botanicals',
          lines: [{ itemQuery: 'Rigid cylinder', packaging: cylinderSpec }],
        },
        ctx,
      );
      expect(res.kind).toBe('question');
      if (res.kind !== 'question') return;
      expect(res.question).toContain('How many');
      expect(res.question).toContain(
        '500 at 12.40 each, 1,000 at 9.50 each AED',
      );
    });
  });
});
