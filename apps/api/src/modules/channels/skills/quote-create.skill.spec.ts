import { CHANNEL_SKILLS, PERMISSIONS } from '@saas/shared';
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
    message: 'create a quote for Acme Corp: 5 Laptops at 1200 and 10 Mice at 25',
  };

  beforeEach(() => {
    quotesService = {
      createQuote: jest.fn(),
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
    const previewText = await skill.preview(
      {
        customerName: 'Acme Corp',
        title: 'Office Hardware',
        currency: 'USD',
        lines: [
          { description: 'Laptop', quantity: 5, unitPrice: 1200, subtotal: 6000 },
          { description: 'Mouse', quantity: 10, unitPrice: 25, subtotal: 250 },
        ],
        totalAmount: 6250,
      },
      ctx,
    );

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
          { description: 'Laptop', quantity: 5, unitPrice: 1200, subtotal: 6000 },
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
          expect.objectContaining({ description: 'Laptop', quantity: 5, unitPrice: 1200 }),
          expect.objectContaining({ description: 'Mouse', quantity: 10, unitPrice: 25 }),
        ]),
      }),
    );

    expect(outcome.resultType).toBe('QUOTE');
    expect(outcome.resultId).toBe('quote-uuid-99');
    expect(outcome.reply).toContain('QT-2026-0042');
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
    const rfq = { costItem: jest.fn() };
    const withRfq = () =>
      new QuoteCreateSkill(
        quotesService as unknown as QuotesService,
        contactsService as unknown as ContactsService,
        rfq as any,
      );

    beforeEach(() => rfq.costItem.mockReset());

    it('asks for a price instead of quoting a plain item at zero', async () => {
      const res = await skill.resolve(
        { customerQuery: 'Acme', lines: [{ itemQuery: 'Gift bags', qty: 200 }] },
        ctx,
      );
      expect(res.kind).toBe('question');
      if (res.kind === 'question') expect(res.question).toContain('unit price');
    });

    it('asks how many instead of assuming one', async () => {
      const res = await skill.resolve(
        { customerQuery: 'Acme', lines: [{ itemQuery: 'Gift bags', unitPrice: 4 }] },
        ctx,
      );
      expect(res.kind).toBe('question');
      if (res.kind === 'question') expect(res.question).toContain('How many');
    });

    it('costs a packaging line with the cost engine', async () => {
      rfq.costItem.mockResolvedValue({
        status: 'priced',
        currency: 'AED',
        questions: [],
        assumptions: ['Print priced as "4 colour" (asked for "2 colour").'],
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
          customerQuery: 'Beni Tsubaki',
          currency: 'USD',
          lines: [{ itemQuery: 'Rigid cylinder', qty: 1000, packaging: cylinderSpec }],
        },
        { ...ctx, permissions: [PERMISSIONS.QUOTE_CREATE, PERMISSIONS.QUOTE_VIEW_COST] },
      );

      expect(rfq.costItem).toHaveBeenCalledWith(
        'org-uuid-1',
        expect.objectContaining({ kind: 'rigid_cylinder', quantity: 1000 }),
      );
      expect(res.kind).toBe('resolved');
      if (res.kind !== 'resolved') return;
      expect(res.value.currency).toBe('AED');
      expect(res.value.totalAmount).toBe(9500);
      expect(res.value.lines[0]).toMatchObject({ templateId: 'tmpl-cyl', unitPrice: 9.5, unitCost: 6.2 });
      expect(res.value.notes?.join(' ')).toContain('Costed in AED');

      const preview = await skill.preview(res.value, ctx);
      expect(preview).toContain('cost 6.20 each, margin 35%');
      expect(preview).toContain('4 colour');

      quotesService.createQuote = jest.fn().mockResolvedValue({
        id: 'q1',
        quoteNumber: 'QT-1',
        customerName: 'Beni Tsubaki',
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
        }),
      );
    });

    it('hides cost from someone who may not see it', async () => {
      const preview = await skill.preview(
        {
          customerName: 'X',
          title: 'T',
          currency: 'AED',
          lines: [{ description: 'Cyl', quantity: 10, unitPrice: 9, subtotal: 90, templateId: 't', unitCost: 6 }],
          totalAmount: 90,
          showCost: false,
        },
        ctx,
      );
      expect(preview).not.toContain('cost 6');
    });

    it('asks how many when the request has no quantity, with prices for common runs', async () => {
      rfq.costItem.mockResolvedValue({
        status: 'needs_info',
        currency: 'AED',
        questions: ['How many "Rigid cylinder" does the customer need?'],
        assumptions: [],
        indicative: [
          { quantity: 500, unitPrice: 12.4, totalPrice: 6200, unitCost: 8, marginPct: 35 },
          { quantity: 1000, unitPrice: 9.5, totalPrice: 9500, unitCost: 6.2, marginPct: 35 },
        ],
      });
      const res = await withRfq().resolve(
        { customerQuery: 'Beni Tsubaki', lines: [{ itemQuery: 'Rigid cylinder', packaging: cylinderSpec }] },
        ctx,
      );
      expect(res.kind).toBe('question');
      if (res.kind !== 'question') return;
      expect(res.question).toContain('How many');
      expect(res.question).toContain('500 at 12.40 each, 1,000 at 9.50 each AED');
    });
  });
});
