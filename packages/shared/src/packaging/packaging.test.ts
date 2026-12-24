import { describe, expect, it } from 'vitest';
import { costTemplate } from '../costing/engine';
import { findStarterTemplate } from '../costing/templates/starters';
import type { ExprValue } from '../costing/expression';
import { benchmarkPriceAt, checkPriceAgainstBenchmarks, type PriceBenchmark } from './benchmarks';
import { DEFAULT_BOUGHT_IN_PARTS, findBoughtInPart, priceBoughtInPart } from './bought-in';
import { findCheaperOptions } from './cheaper-options';
import { trackEnquiries, type TrackedThread } from './enquiries';
import { DEFAULT_HOUSE_RULES, checkHouseRules, plasticTermsIn, type HouseRules } from './house-rules';
import { DEFAULT_QUOTING_PLAYBOOK, kindForTemplateKey, quotingPlaybookSchema, resolveQuotingPlaybook } from './playbook';
import { QUOTE_REPLY_TERMS, quoteTermsText, renderQuoteReply } from './reply-template';

const tubeBox: PriceBenchmark = {
  id: 'test-tube',
  label: 'Tube box with gold collar',
  kind: 'rigid_cylinder',
  customer: 'Northwind Perfumes',
  date: '2026-11',
  currency: 'AED',
  points: [
    { quantity: 500, unitPrice: 50 },
    { quantity: 1000, unitPrice: 40 },
  ],
  comparable: true,
  source: 'test',
};

describe('past-price benchmarks', () => {
  it('reads a price between and just beyond the quoted quantities, and nothing far beyond', () => {
    expect(benchmarkPriceAt(tubeBox, 500)).toBe(50);
    const mid = benchmarkPriceAt(tubeBox, 700)!;
    expect(mid).toBeLessThan(50);
    expect(mid).toBeGreaterThan(40);
    expect(benchmarkPriceAt(tubeBox, 2000)!).toBeLessThan(40);
    expect(benchmarkPriceAt(tubeBox, 10000)).toBeNull();
    expect(benchmarkPriceAt(tubeBox, 50)).toBeNull();
  });

  it('warns when a new price falls below a past one, and names it', () => {
    const check = checkPriceAgainstBenchmarks(
      { kind: 'rigid_cylinder', quantity: 1000, unitPrice: 30, currency: 'AED' },
      [tubeBox],
    );
    expect(check.status).toBe('below');
    expect(check.message).toContain('Northwind Perfumes');
    expect(check.message).toContain('works out at AED 40 at 1,000');

    expect(
      checkPriceAgainstBenchmarks({ kind: 'rigid_cylinder', quantity: 1000, unitPrice: 39, currency: 'AED' }, [tubeBox])
        .status,
    ).toBe('within');
    expect(
      checkPriceAgainstBenchmarks({ kind: 'shipping_mailer', quantity: 1000, unitPrice: 1, currency: 'AED' }, [tubeBox])
        .status,
    ).toBe('none');
    expect(
      checkPriceAgainstBenchmarks({ kind: 'rigid_cylinder', quantity: 1000, unitPrice: 1, currency: 'USD' }, [tubeBox])
        .status,
    ).toBe('none');
  });

  it('skips one-off pieces marked not comparable', () => {
    const display = { ...tubeBox, id: 'display', comparable: false, points: [{ quantity: 4, unitPrice: 2000 }] };
    expect(
      checkPriceAgainstBenchmarks({ kind: 'rigid_cylinder', quantity: 5, unitPrice: 100, currency: 'AED' }, [display])
        .status,
    ).toBe('none');
  });
});

describe('house rules', () => {
  const rules: HouseRules = {
    noStandaloneMailer: true,
    flagPlastics: true,
    coreMaterials: ['PU leather'],
    wording: { mailer: 'No mailers on their own', plastics: null, core: null },
  };

  it('flags nothing with the default rules', () => {
    expect(checkHouseRules([{ kind: 'shipping_mailer', description: 'PVC mailer' }], DEFAULT_HOUSE_RULES)).toEqual([]);
  });

  it('flags a mailer with no rigid box, more firmly when it is plastic, and quotes the rule', () => {
    const flags = checkHouseRules([{ kind: 'shipping_mailer', description: 'Poly mailer bag' }], rules);
    const mailer = flags.find((f) => f.code === 'MAILER_ONLY')!;
    expect(mailer.message).toContain('plastic');
    expect(mailer.message).toContain('"No mailers on their own"');
    expect(flags.some((f) => f.code === 'PLASTIC_PART')).toBe(true);
  });

  it('lets a mailer that ships a rigid box through', () => {
    const flags = checkHouseRules(
      [
        { kind: 'rigid_cylinder', description: 'Cylinder' },
        { kind: 'shipping_mailer', description: 'E-flute mailer' },
      ],
      rules,
    );
    expect(flags).toEqual([]);
  });

  it('does not count PU leather as plastic, and notes it as a core material', () => {
    expect(plasticTermsIn('PU leather box with vegan leather strap')).toEqual([]);
    expect(plasticTermsIn('box with acrylic lid and EVA foam')).toEqual(['acrylic', 'EVA foam']);
    const flags = checkHouseRules([{ kind: 'rigid_box', description: 'PU leather gift box', insert: 'XLPE foam' }], rules);
    expect(flags.map((f) => f.code).sort()).toEqual(['CORE_MATERIAL', 'PLASTIC_PART']);
  });
});

describe('bought-in parts', () => {
  it('prices at the tier the quantity falls in and spreads the setup', () => {
    const cloth = DEFAULT_BOUGHT_IN_PARTS.find((p) => p.key === 'microfibre-cloth-40')!;
    expect(priceBoughtInPart(cloth, 100).unitCost).toBe(9);
    const at600 = priceBoughtInPart(cloth, 600);
    expect(at600.unitCost).toBe(6);
    expect(at600.totalCost).toBe(6 * 600 + 150);
    expect(at600.unitCostWithSetup).toBe(6.25);
    expect(() => priceBoughtInPart(cloth, 0)).toThrow();
  });

  it('finds the part a request means, the most specific name first', () => {
    expect(findBoughtInPart('2 clear stickers per box')?.key).toBe('clear-sticker');
    expect(findBoughtInPart('logo sticker on the lid')?.key).toBe('logo-sticker-40');
    expect(findBoughtInPart('10 inch video screen')?.key).toBe('screen-10in');
    expect(findBoughtInPart('10.1 inch screen')?.key).toBe('screen-10in');
    expect(findBoughtInPart('video screen')?.key).toBe('screen-7in');
    expect(findBoughtInPart('magnetic lock')?.key).toBe('closure-magnetic');
    expect(findBoughtInPart('push lock')?.key).toBe('closure-push-lock');
    expect(findBoughtInPart('a 7 inch screen playing the video')?.key).toBe('screen-7in');
    expect(findBoughtInPart('satin ribbon')?.key).toBe('logo-ribbon-roll');
    expect(findBoughtInPart('a surprise')).toBeNull();
    expect(findBoughtInPart('clear sticker')!.plastic).toBe(true);
  });
});

describe('the reply template', () => {
  it('writes the same terms into every reply', () => {
    const text = renderQuoteReply({
      recipientName: 'Sam',
      senderName: 'Alex',
      companyName: 'Example Packaging',
      currency: 'AED',
      items: [{ description: 'Rigid cylinder', tiers: [{ quantity: 1000, unitPrice: 44.25 }] }],
      oneOffs: [{ label: 'Foil block', amount: 500 }],
      options: [{ label: 'No debossing', unitPrice: 42, saving: 2.25 }],
      questions: ['How many do you need?'],
    });
    expect(text.startsWith('Hi Sam,')).toBe(true);
    expect(text).toContain('• 1,000 pcs: AED 44.25 each');
    expect(text).toContain('Foil block: AED 500.00');
    expect(text).toContain('saves AED 2.25');
    expect(text).toContain(`Production: ${QUOTE_REPLY_TERMS.productionLeadTime}.`);
    expect(text).toContain('valid for 15 days');
    expect(text.trimEnd().endsWith('Example Packaging')).toBe(true);
    expect(quoteTermsText()).toContain('Payment: 50% advance, balance on delivery.');
  });
});

describe('cheaper options', () => {
  const cylinder = findStarterTemplate('rigid-cylinder')!;
  const price = (parameters: Record<string, ExprValue>) =>
    costTemplate(cylinder.template, cylinder.catalog, parameters, 1000).price.unitPrice;
  const build = { ...cylinder.example.parameters, foil: true, deboss: true, insert: 'flocked EVA', collar: true };

  it('prices each swap that fits the build, biggest saving first, and all of them together', async () => {
    const result = (await findCheaperOptions(build, cylinder.template.parameters, price))!;
    const ids = result.options.map((o) => o.id);
    expect(ids).toEqual(expect.arrayContaining(['no-foil', 'no-deboss', 'no-eva', 'no-collar']));
    expect(ids).not.toContain('pu-to-paper');
    for (let i = 1; i < result.options.length; i++) {
      expect(result.options[i - 1].saving).toBeGreaterThanOrEqual(result.options[i].saving);
    }
    expect(result.options.find((o) => o.id === 'no-eva')!.removesPlastic).toBe(true);
    expect(result.combined!.unitPrice).toBeLessThan(Math.min(...result.options.map((o) => o.unitPrice)));
  });

  it('offers nothing when the build is already bare', async () => {
    const bare = { ...build, foil: false, deboss: false, insert: 'none', collar: false, ribbon: false, print: 'none' };
    const result = (await findCheaperOptions(bare, cylinder.template.parameters, price))!;
    expect(result.options).toEqual([]);
    expect(result.combined).toBeNull();
  });
});

describe('the handmade rigid box', () => {
  const handmade = findStarterTemplate('handmade-rigid-box')!;
  const run = (quantity: number, overrides: Record<string, ExprValue> = {}) =>
    costTemplate(handmade.template, handmade.catalog, { ...handmade.example.parameters, ...overrides }, quantity);

  it('costs more a piece on a short run, with a setup charge up to 50 pieces', () => {
    const one = run(1);
    const ten = run(10);
    const hundred = run(100);
    expect(one.price.unitPrice).toBeGreaterThan(ten.price.unitPrice);
    expect(ten.price.unitPrice).toBeGreaterThan(hundred.price.unitPrice);
    expect(ten.tooling.some((t) => t.key === 'setup')).toBe(true);
    expect(hundred.tooling.some((t) => t.key === 'setup')).toBe(false);
    expect(one.materials.find((m) => m.key === 'board')!.purchaseUnits).toBeGreaterThan(
      ten.materials.find((m) => m.key === 'board')!.purchaseUnits / 10,
    );
  });

  it('prices PU leather above specialty paper and charges delivery by size', () => {
    expect(run(100).price.unitPrice).toBeGreaterThan(run(100, { covering: 'specialty paper' }).price.unitPrice);
    const small = run(100).materials.find((m) => m.key === 'delivery')!;
    const big = run(100, { length_mm: 600, width_mm: 400, height_mm: 300 }).materials.find((m) => m.key === 'delivery')!;
    expect(big.cost).toBeGreaterThan(small.cost);
    expect(run(100, { delivery: false }).materials.some((m) => m.key === 'delivery')).toBe(false);
  });
});

describe('tracking enquiries', () => {
  const own = ['example.com'];
  const now = new Date('2026-12-18T09:00:00Z');
  const thread = (id: string, messages: TrackedThread['messages'], subject = 'Request for quotation: gift boxes') => ({
    id,
    subject,
    messages,
  });

  it('lists unanswered requests longest first, counts follow-ups and spots forwards that got no reply', () => {
    const report = trackEnquiries(
      [
        thread('waiting', [
          { fromEmail: 'buyer@brand.ae', toEmails: ['info@example.com'], sentAt: '2026-12-01T08:00:00Z', bodyText: 'Please quote 500 boxes' },
          { fromEmail: 'buyer@brand.ae', toEmails: ['info@example.com'], sentAt: '2026-12-14T08:00:00Z', bodyText: 'Gentle reminder, any update on the quote?' },
        ]),
        thread('forwarded', [
          { fromEmail: 'ops@shop.ae', toEmails: ['info@example.com'], sentAt: '2026-12-10T08:00:00Z', bodyText: 'Price for 1000 mailers?' },
          { fromEmail: 'info@example.com', toEmails: ['sales@example.com'], sentAt: '2026-12-10T09:00:00Z' },
        ]),
        thread('answered', [
          { fromEmail: 'a@b.ae', toEmails: ['info@example.com'], sentAt: '2026-12-15T08:00:00Z', bodyText: 'Quotation for boxes please' },
          { fromEmail: 'sales@example.com', toEmails: ['a@b.ae'], ccEmails: ['info@example.com'], sentAt: '2026-12-16T08:00:00Z' },
        ]),
        thread('newsletter', [{ fromEmail: 'news@tool.com', toEmails: ['info@example.com'], sentAt: '2026-12-17T08:00:00Z', bodyText: 'Our new features' }], 'December news'),
      ],
      own,
      now,
      2,
    );
    expect(report.needsReply.map((t) => t.threadId)).toEqual(['forwarded', 'waiting']);
    const waiting = report.needsReply.find((t) => t.threadId === 'waiting')!;
    expect(waiting).toMatchObject({ status: 'overdue', daysWaiting: 4, followUps: 1, unansweredFollowUps: 1, kind: 'rfq' });
    expect(waiting.firstAskedAt).toBe('2026-12-01T08:00:00.000Z');
    const forwarded = report.needsReply.find((t) => t.threadId === 'forwarded')!;
    expect(forwarded).toMatchObject({ status: 'forwarded_only', forwardedTo: ['sales@example.com'], daysWaiting: 8 });
    expect(report.answered.map((t) => t.threadId)).toEqual(['answered']);
    expect(report.counts).toEqual({ rfqs: 3, needsReply: 2, overdue: 2, forwardedOnly: 1, unansweredFollowUps: 1 });
  });

  it('needs the shop’s own addresses', () => {
    expect(() => trackEnquiries([], [], now)).toThrow();
  });
});

describe('the quoting playbook', () => {
  it('falls back to the defaults for anything not set or no longer valid', () => {
    expect(resolveQuotingPlaybook(null)).toEqual(DEFAULT_QUOTING_PLAYBOOK);
    const resolved = resolveQuotingPlaybook({ replyTerms: { payment: 'cash' }, enquiries: { ownAddresses: ['example.com'], slaDays: 3 } });
    expect(resolved.replyTerms).toEqual(QUOTE_REPLY_TERMS);
    // A playbook saved before the switch existed gets it on.
    expect(resolved.enquiries).toEqual({ ownAddresses: ['example.com'], slaDays: 3, autoDraft: true });
  });

  it('the defaults are a valid playbook', () => {
    expect(quotingPlaybookSchema.safeParse(DEFAULT_QUOTING_PLAYBOOK).success).toBe(true);
  });

  it('knows which kind of item each packaging template prices', () => {
    expect(kindForTemplateKey('handmade-rigid-box')).toBe('rigid_box');
    expect(kindForTemplateKey('eflute-mailer')).toBe('shipping_mailer');
    expect(kindForTemplateKey('label-run')).toBe('label');
    expect(kindForTemplateKey('paper-bag')).toBe('paper_bag');
    expect(kindForTemplateKey('bought-in-item')).toBe('bought_in');
    expect(kindForTemplateKey('sheet-metal-part')).toBeNull();
  });
});
