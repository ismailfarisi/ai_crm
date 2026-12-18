import type { Repository } from 'typeorm';
import type { RfqItemSpec } from '@saas/shared';
import { RfqCostingService } from './rfq-costing.service';
import type { CostingService } from './costing.service';
import type { AiService } from '../ai/ai.service';
import type { ProductTemplate } from './entities/product-template.entity';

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
    service = new RfqCostingService(
      costing as unknown as CostingService,
      ai as unknown as AiService,
      templates as unknown as Repository<ProductTemplate>,
    );
  });

  it('prices a line with the tenant template, fitting options it does not offer', async () => {
    const result = await service.costItem('t1', spec());
    expect(result.status).toBe('priced');
    expect(result.currency).toBe('AED');
    // A starter installed twice is found under its numbered key.
    expect(costing.resolveLines).toHaveBeenCalledWith('t1', {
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
        customerName: 'Beni Tsubaki',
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
    expect(draft.extraction.customerName).toBe('Beni Tsubaki');
    expect(draft.lines.map((l) => l.status)).toEqual(['priced']);
  });

  it('drafts nothing from a malformed reading', async () => {
    ai.generateStructured.mockResolvedValue({
      data: { items: [{ kind: 'spaceship' }] },
    });
    const draft = await service.draftFromText('t1', 'gibberish');
    expect(draft.lines).toEqual([]);
  });
});
