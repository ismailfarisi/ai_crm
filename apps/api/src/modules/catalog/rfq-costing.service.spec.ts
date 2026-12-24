import type { Repository } from 'typeorm';
import {
  DEFAULT_QUOTING_PLAYBOOK,
  type PriceBenchmark,
  type QuotingPlaybook,
  type RfqItemSpec,
} from '@saas/shared';
import { RfqCostingService } from './rfq-costing.service';
import type { CostingService } from './costing.service';
import type { AiService } from '../ai/ai.service';
import type { ProductTemplate } from './entities/product-template.entity';
import type { QuotingPlaybookService } from './quoting-playbook.service';
import { draftQuestions, draftReviewNotes } from './rfq-draft-notes';

const spec = (overrides: Partial<RfqItemSpec> = {}): RfqItemSpec => ({
  kind: 'rigid_cylinder',
  description: 'Rigid cylinder',
  quantity: 1000,
  length_mm: null,
  width_mm: null,
  height_mm: 128,
  diameter_mm: 72,
  print_colours: 2,
  print_both_sides: null,
  print_inside: null,
  lamination: null,
  foil: true,
  deboss: true,
  ribbon: true,
  magnet: null,
  collar: true,
  insert: 'flocked EVA',
  peel_seal: null,
  tear_strip: null,
  wax_seal: null,
  kraft_sleeve: null,
  fold: null,
  board_wall: null,
  source: null,
  supplier_unit_price: null,
  freight_per_order: null,
  covering: null,
  extras: null,
  ...overrides,
});

const template = (templateKey: string, id: string) =>
  ({
    id,
    templateKey,
    currency: 'AED',
    parameters: [
      {
        key: 'diameter_mm',
        label: 'Diameter',
        type: 'NUMBER',
        min: 30,
        max: 200,
      },
      { key: 'height_mm', label: 'Height', type: 'NUMBER' },
      { key: 'collar', label: 'Collar', type: 'BOOLEAN' },
      {
        key: 'print',
        label: 'Print',
        type: 'ENUM',
        options: ['none', '1 colour', '4 colour'],
      },
      { key: 'foil', label: 'Foil', type: 'BOOLEAN' },
      { key: 'deboss', label: 'Deboss', type: 'BOOLEAN' },
      { key: 'ribbon', label: 'Ribbon', type: 'BOOLEAN' },
      {
        key: 'insert',
        label: 'Insert',
        type: 'ENUM',
        options: ['none', 'flocked EVA'],
      },
    ],
  }) as unknown as ProductTemplate;

describe('RfqCostingService', () => {
  let costing: { resolveLines: jest.Mock; priceBreaks: jest.Mock };
  let ai: { generateStructured: jest.Mock };
  let templates: { find: jest.Mock };
  let playbooks: { get: jest.Mock; benchmarks: jest.Mock };
  let playbook: QuotingPlaybook;
  let benchmarks: PriceBenchmark[];
  let service: RfqCostingService;

  beforeEach(() => {
    costing = {
      resolveLines: jest.fn().mockResolvedValue({
        lines: [
          {
            id: 'line_1',
            type: 'product',
            description: 'Rigid cylinder (72 × 128mm)',
            quantity: 1000,
            unitPrice: 9.5,
            subtotal: 9500,
            templateId: 'tmpl-2',
            cost: { unitCost: 6.2, totalCost: 6200, source: 'COMPUTED' },
          },
        ],
        warnings: [],
      }),
      priceBreaks: jest.fn().mockResolvedValue({
        breaks: [
          {
            quantity: 500,
            unitPrice: 12,
            totalPrice: 6000,
            unitCost: 8,
            marginPct: 33,
          },
        ],
      }),
    };
    ai = { generateStructured: jest.fn() };
    templates = {
      find: jest
        .fn()
        .mockResolvedValue([
          template('rsc-carton', 'tmpl-1'),
          template('rigid-cylinder-2', 'tmpl-2'),
        ]),
    };
    playbook = structuredClone(DEFAULT_QUOTING_PLAYBOOK);
    benchmarks = [];
    playbooks = {
      get: jest.fn(() => Promise.resolve(playbook)),
      benchmarks: jest.fn(() => Promise.resolve(benchmarks)),
    };
    service = new RfqCostingService(
      costing as unknown as CostingService,
      ai as unknown as AiService,
      templates as unknown as Repository<ProductTemplate>,
      playbooks as unknown as QuotingPlaybookService,
    );
  });

  it('prices a line with the tenant template, fitting options it does not offer', async () => {
    const result = await service.costItem('t1', spec());
    expect(result.status).toBe('priced');
    expect(result.currency).toBe('AED');
    // A starter installed twice is found under its numbered key.
    expect(costing.resolveLines).toHaveBeenCalledWith('t1', {
      currency: 'AED',
      lines: [
        expect.objectContaining({
          kind: 'TEMPLATE',
          templateId: 'tmpl-2',
          quantity: 1000,
          parameters: expect.objectContaining({
            print: '4 colour',
            insert: 'flocked EVA',
            foil: true,
          }),
        }),
      ],
    });
    expect(result.assumptions.join(' ')).toContain('4 colour');
    expect(result.item?.description).toContain('Rigid cylinder');
  });

  it('asks for a price when the cost engine cannot cost the line, without failing', async () => {
    costing.resolveLines.mockRejectedValueOnce(
      new Error('Material "board" is missing'),
    );
    const result = await service.costItem('t1', spec());
    expect(result.status).toBe('needs_info');
    expect(result.item).toBeUndefined();
    expect(result.questions[0]).toContain('could not be costed');
    expect(result.questions[0]).toContain('What unit price');
  });

  it('asks how many and shows prices for common runs, without pricing the line', async () => {
    const result = await service.costItem('t1', spec({ quantity: null }));
    expect(result.status).toBe('needs_info');
    expect(costing.resolveLines).not.toHaveBeenCalled();
    expect(result.questions[0]).toContain('How many');
    expect(result.indicative).toHaveLength(1);
    expect(costing.priceBreaks).toHaveBeenCalledWith(
      't1',
      'tmpl-2',
      expect.objectContaining({ quantities: [500, 1000, 2000] }),
    );
  });

  it('asks for the size and gives no indicative prices when it is missing', async () => {
    const result = await service.costItem('t1', spec({ diameter_mm: null }));
    expect(result.status).toBe('needs_info');
    expect(result.indicative).toBeUndefined();
    expect(costing.priceBreaks).not.toHaveBeenCalled();
  });

  it('says when the template is not set up yet', async () => {
    const result = await service.costItem(
      't1',
      spec({
        kind: 'shipping_mailer',
        length_mm: 192,
        width_mm: 146,
        height_mm: 79,
      }),
    );
    expect(result.status).toBe('no_template');
    expect(result.questions[0]).toContain('eflute-mailer');
  });

  it('reads a request with the model and costs each item', async () => {
    ai.generateStructured.mockResolvedValue({
      data: {
        customerName: 'Lumen Botanicals',
        customerEmail: null,
        currency: null,
        items: [spec()],
      },
    });
    const draft = await service.draftFromText(
      't1',
      'Please quote 1000 cylinders',
      'u1',
    );
    expect(ai.generateStructured).toHaveBeenCalledWith(
      'quote.rfq_extract',
      expect.objectContaining({ schemaName: 'read_rfq' }),
      { organizationId: 't1', userId: 'u1' },
    );
    expect(draft.extraction.customerName).toBe('Lumen Botanicals');
    expect(draft.lines.map((l) => l.status)).toEqual(['priced']);
  });

  it.each([
    ['application/pdf', '255044462d', 'document'],
    ['image/png', '89504e470d0a1a0a', 'image'],
    ['image/jpeg', 'ffd8ff', 'image'],
  ])('reads %s only into review fields', async (mimetype, hex, type) => {
    const buffer = Buffer.from(hex, 'hex');
    ai.generateStructured.mockResolvedValue({
      data: { items: [spec({ supplier_unit_price: 900 })] },
    });
    const rows = await service.readDocument('t1', 'u1', {
      mimetype,
      buffer,
      size: buffer.length,
      originalname: 'test',
    });
    expect(rows[0]).toMatchObject({ quantity: 1000, diameter_mm: 72 });
    expect(rows[0]).not.toHaveProperty('supplier_unit_price');
    expect(ai.generateStructured).toHaveBeenCalledWith(
      'quote.rfq_extract',
      expect.objectContaining({
        messages: [
          {
            role: 'user',
            content: [
              expect.anything(),
              { type, mimeType: mimetype, data: buffer.toString('base64') },
            ],
          },
        ],
      }),
      { organizationId: 't1', userId: 'u1' },
    );
  });

  it('rejects a mislabeled attachment before AI processing', async () => {
    await expect(
      service.readDocument('t1', 'u1', {
        mimetype: 'image/jpeg',
        buffer: Buffer.from('text'),
        size: 4,
        originalname: 'x.jpg',
      }),
    ).rejects.toThrow('file type');
    expect(ai.generateStructured).not.toHaveBeenCalled();
  });

  it('drafts nothing from a malformed reading', async () => {
    ai.generateStructured.mockResolvedValue({
      data: { items: [{ kind: 'spaceship' }] },
    });
    const draft = await service.draftFromText('t1', 'gibberish');
    expect(draft.lines).toEqual([]);
  });

  it('warns when the price is below a past quote for the same kind', async () => {
    benchmarks = [
      {
        id: 'past-1',
        label: 'Cylinder set',
        kind: 'rigid_cylinder',
        customer: 'Earlier client',
        date: '2026-11',
        currency: 'AED',
        points: [{ quantity: 1000, unitPrice: 12 }],
        comparable: true,
        source: 'Sent quote',
      },
    ];
    const result = await service.costItem('t1', spec());
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('below a past quote');
  });

  it('flags plastic parts under the house rules, but not PU leather', async () => {
    playbook.houseRules = {
      ...playbook.houseRules,
      flagPlastics: true,
      coreMaterials: ['PU leather'],
    };
    const result = await service.costItem(
      't1',
      spec({ extras: ['clear window film'], covering: 'PU leather' }),
    );
    const plastic = result.ruleFlags.find((f) => f.code === 'PLASTIC_PART');
    expect(plastic?.found.join(' ')).toContain('film');
    expect(plastic?.found.join(' ')).not.toMatch(/leather/i);
    expect(result.ruleFlags.map((f) => f.code)).toContain('CORE_MATERIAL');
  });

  it('prices bought-in extras from the parts list and asks about the rest', async () => {
    const result = await service.costItem(
      't1',
      spec({ extras: ['satin ribbon', 'enamel lapel pin'] }),
    );
    const [ribbon, hinge] = result.extras;
    expect(ribbon.part?.quantity).toBe(1000);
    expect(ribbon.part?.unitCostWithSetup).toBeGreaterThan(0);
    expect(hinge.part).toBeUndefined();
    expect(hinge.question).toContain('enamel lapel pin');
    expect(draftQuestions([result])).toContain(hinge.question);
  });

  it('offers cheaper builds priced by the cost engine', async () => {
    costing.resolveLines.mockImplementation(
      (
        _t: string,
        input: { lines: { parameters: Record<string, unknown> }[] },
      ) => {
        const p = input.lines[0].parameters;
        const unitPrice = 6 + (p.foil ? 2 : 0) + (p.deboss ? 1.5 : 0);
        return Promise.resolve({
          lines: [
            {
              id: 'line_1',
              type: 'product',
              description: 'Rigid cylinder',
              quantity: 1000,
              unitPrice,
              subtotal: unitPrice * 1000,
              templateId: 'tmpl-2',
            },
          ],
          warnings: [],
        });
      },
    );
    const result = await service.costItem('t1', spec());
    const labels = result.cheaperOptions?.options.map((o) => o.label) ?? [];
    expect(labels[0]).toMatch(/foil/i);
    expect(result.cheaperOptions?.baseUnitPrice).toBe(9.5);
  });

  it('carries the house terms and job-level rules on a draft, with review notes', async () => {
    playbook.houseRules = { ...playbook.houseRules, noStandaloneMailer: true };
    ai.generateStructured.mockResolvedValue({
      data: {
        customerName: null,
        customerEmail: null,
        currency: null,
        items: [
          spec({
            kind: 'shipping_mailer',
            description: 'Mailer box',
            length_mm: 192,
            width_mm: 146,
            height_mm: 79,
          }),
        ],
      },
    });
    const draft = await service.draftFromText('t1', 'mailers please');
    expect(draft.replyTerms).toEqual(playbook.replyTerms);
    expect(draft.ruleFlags.map((f) => f.code)).toEqual(['MAILER_ONLY']);
    expect(draftReviewNotes(draft)).toContain('House rules to check:');
  });

  describe('a template marked with a currency other than the base', () => {
    beforeEach(() => {
      templates.find.mockResolvedValue([
        { ...template('rigid-cylinder', 'tmpl-usd'), currency: 'USD' },
      ]);
    });

    it('prices the line, its cheaper builds and its price breaks in that currency', async () => {
      const line = await service.costItem('org-1', spec());
      expect(line).toMatchObject({ status: 'priced', currency: 'USD' });
      for (const [, payload] of costing.resolveLines.mock.calls) {
        expect(payload.currency).toBe('USD');
      }
      expect(costing.resolveLines.mock.calls.length).toBeGreaterThan(1);

      await service.costItem('org-1', spec({ quantity: null }));
      expect(costing.priceBreaks).toHaveBeenCalledWith(
        'org-1',
        'tmpl-usd',
        expect.objectContaining({ currency: 'USD' }),
      );
    });

    it('asks for a price when there is no exchange rate', async () => {
      costing.resolveLines.mockRejectedValue(
        new Error('There is no USD → AED exchange rate'),
      );
      const line = await service.costItem('org-1', spec());
      expect(line.status).toBe('needs_info');
      expect(line.item).toBeUndefined();
      expect(line.questions[0]).toContain('no USD → AED exchange rate');
    });
  });

  describe('more quantities, options and bought-in items', () => {
    it('prices the other quantities the customer asked about', async () => {
      costing.priceBreaks.mockResolvedValueOnce({
        breaks: [
          { quantity: 1000, unitPrice: 9.5, totalPrice: 9500, unitCost: 6.2, marginPct: 35 },
          { quantity: 2000, unitPrice: 8.1, totalPrice: 16200, unitCost: 5.4, marginPct: 33 },
        ],
      });
      const line = await service.costItem('t1', spec({ quantities: [2000, 1000] }));
      expect(line.status).toBe('priced');
      expect(costing.priceBreaks).toHaveBeenCalledWith(
        't1',
        'tmpl-2',
        expect.objectContaining({ quantities: [1000, 2000] }),
      );
      const notes = draftReviewNotes({
        extraction: { items: [] },
        lines: [line],
        ruleFlags: [],
        replyTerms: playbook.replyTerms,
      });
      expect(notes).toContain('Other quantities the customer asked about');
      expect(notes).toContain('2,000 at AED 8.10 each');
    });

    it('keeps an option apart from the item it replaces', async () => {
      ai.generateStructured.mockResolvedValueOnce({
        data: {
          customerName: null,
          customerEmail: null,
          currency: null,
          items: [
            spec({ description: 'Gift cylinder' }),
            spec({ description: 'Square box option', kind: 'carton', alternative_of: 0, length_mm: 100, width_mm: 100, height_mm: 100 }),
            spec({ description: 'Bad pointer', alternative_of: 7 }),
          ],
        },
        model: 'm',
        usage: { inputTokens: 1, outputTokens: 1 },
      });
      const draft = await service.draftFromText('t1', 'cylinder or a square box');
      expect(draft.lines[0].alternativeOf).toBeUndefined();
      expect(draft.lines[1].alternativeOf).toBe(0);
      expect(draft.lines[2].alternativeOf).toBeUndefined();
      expect(draftReviewNotes(draft)).toContain('Square box option instead of Gift cylinder');
    });

    const boughtIn = () =>
      ({
        id: 'tmpl-9',
        templateKey: 'bought-in-item',
        currency: 'AED',
        parameters: [
          { key: 'supplier_unit_price', label: 'Supplier unit price', type: 'NUMBER' },
          { key: 'freight_per_order', label: 'Freight', type: 'NUMBER' },
        ],
      }) as unknown as ProductTemplate;

    it('prices a bought-in item from the parts list, and says so', async () => {
      templates.find.mockResolvedValue([boughtIn()]);
      const line = await service.costItem(
        't1',
        spec({ kind: 'bought_in', description: 'Magnetic closure set', quantity: 500 }),
      );
      expect(line.status).toBe('priced');
      expect(costing.resolveLines).toHaveBeenCalledWith(
        't1',
        expect.objectContaining({
          lines: [expect.objectContaining({ parameters: expect.objectContaining({ supplier_unit_price: 6 }) })],
        }),
      );
      expect(line.assumptions.join(' ')).toContain('parts list');
    });

    it('asks for the supplier price of a bought-in item it does not know', async () => {
      templates.find.mockResolvedValue([boughtIn()]);
      const line = await service.costItem(
        't1',
        spec({ kind: 'bought_in', description: 'Strawberry punnet 250 g', quantity: 50000 }),
      );
      expect(line.status).toBe('needs_info');
      expect(line.questions[0]).toContain('supplier charge');
    });
  });
});
