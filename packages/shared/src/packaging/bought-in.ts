/**
 * Parts a packaging house buys in and fits rather than makes: screens,
 * ribbon, stickers, cloths, leather holders, closures.
 *
 * The defaults are AED cost estimates for UAE suppliers, December 2026. They
 * stay estimates until a supplier quotes, so each carries `estimate: true`; a
 * shop replaces them with its own supplier prices in its quoting playbook.
 */
/** The parts list is kept in this currency, whatever the templates are in. */
export const BOUGHT_IN_CURRENCY = 'AED';

export interface BoughtInTier {
  /** The price applies from this many pieces up. */
  minQty: number;
  unitCost: number;
}

export interface BoughtInPart {
  key: string;
  name: string;
  /** What one unit is: a piece, a roll, a set. */
  unit: string;
  category: 'electronics' | 'trim' | 'print' | 'closure' | 'textile' | 'leather' | 'packing';
  /** Cheapest tier last is not required: tiers are sorted when priced. */
  tiers: BoughtInTier[];
  /** Plates, dies or setup the supplier charges once an order. */
  setupCost: number;
  /** A plastic part: flagged on a quote when the shop's rules flag plastics. */
  plastic: boolean;
  /** Where the price came from. */
  source: string;
  /** True until a supplier quote replaces it. */
  estimate: boolean;
}

const one = (unitCost: number): BoughtInTier[] => [{ minQty: 1, unitCost }];

export const DEFAULT_BOUGHT_IN_PARTS: BoughtInPart[] = [
  { key: 'screen-10in', name: '10.1" video screen with battery', unit: 'piece', category: 'electronics', tiers: one(190), setupCost: 300, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  { key: 'screen-7in', name: '7" video screen with battery', unit: 'piece', category: 'electronics', tiers: one(110), setupCost: 300, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  { key: 'screen-fitting', name: 'Screen fitting and wiring', unit: 'piece', category: 'electronics', tiers: one(20), setupCost: 0, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  { key: 'qr-card-brass', name: 'Etched brass QR card', unit: 'piece', category: 'print', tiers: one(18), setupCost: 250, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  { key: 'qr-card-foil', name: 'Foiled QR card', unit: 'piece', category: 'print', tiers: one(3), setupCost: 0, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  { key: 'folder-leather-a4', name: 'A4 PU leather folder', unit: 'piece', category: 'leather', tiers: one(45), setupCost: 0, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  { key: 'folder-board-a4', name: 'A4 covered board folder', unit: 'piece', category: 'print', tiers: one(30), setupCost: 0, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  { key: 'closure-magnetic', name: 'Magnetic closure set', unit: 'set', category: 'closure', tiers: one(6), setupCost: 0, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  { key: 'closure-push-lock', name: 'Push lock', unit: 'piece', category: 'closure', tiers: one(15), setupCost: 0, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  { key: 'drawer-pull', name: 'Drawer pull', unit: 'piece', category: 'closure', tiers: one(8), setupCost: 0, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  { key: 'hinges', name: 'Hinge pair', unit: 'pair', category: 'closure', tiers: one(6), setupCost: 0, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  {
    key: 'microfibre-cloth-40',
    name: 'Microfibre cloth 40 × 40 cm, printed',
    unit: 'piece',
    category: 'textile',
    tiers: [
      { minQty: 1, unitCost: 9 },
      { minQty: 300, unitCost: 7 },
      { minQty: 600, unitCost: 6 },
      { minQty: 1200, unitCost: 5.5 },
    ],
    setupCost: 150,
    plastic: false,
    source: 'UAE supplier estimate, Dec 2026',
    estimate: true,
  },
  {
    key: 'microfibre-cloth-15',
    name: 'Microfibre lens cloth 15 × 18 cm, printed',
    unit: 'piece',
    category: 'textile',
    tiers: [
      { minQty: 1, unitCost: 1.75 },
      { minQty: 1500, unitCost: 1.25 },
    ],
    setupCost: 150,
    plastic: false,
    source: 'UAE supplier estimate, Dec 2026',
    estimate: true,
  },
  {
    key: 'microfibre-pouch',
    name: 'Microfibre drawstring pouch, printed',
    unit: 'piece',
    category: 'textile',
    tiers: [
      { minQty: 1, unitCost: 3.5 },
      { minQty: 1500, unitCost: 2.75 },
    ],
    setupCost: 150,
    plastic: false,
    source: 'UAE supplier estimate, Dec 2026',
    estimate: true,
  },
  {
    key: 'brush',
    name: 'Detailing brush, branded',
    unit: 'piece',
    category: 'trim',
    tiers: [
      { minQty: 1, unitCost: 14 },
      { minQty: 300, unitCost: 11 },
      { minQty: 600, unitCost: 9.5 },
      { minQty: 1200, unitCost: 8.5 },
    ],
    setupCost: 100,
    plastic: false,
    source: 'UAE supplier estimate, Dec 2026',
    estimate: true,
  },
  {
    key: 'leather-holder',
    name: 'Genuine leather document holder, debossed',
    unit: 'piece',
    category: 'leather',
    tiers: [
      { minQty: 1, unitCost: 32 },
      { minQty: 300, unitCost: 26 },
      { minQty: 600, unitCost: 23 },
      { minQty: 1200, unitCost: 21 },
    ],
    setupCost: 350,
    plastic: false,
    source: 'UAE supplier estimate, Dec 2026',
    estimate: true,
  },
  { key: 'logo-ribbon-roll', name: 'Logo-printed satin ribbon, 100 m roll', unit: 'roll', category: 'trim', tiers: one(107.3), setupCost: 300, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  { key: 'foil-sticker', name: 'Foiled logo sticker', unit: 'piece', category: 'print', tiers: one(1.8), setupCost: 650, plastic: false, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  {
    key: 'logo-sticker-40',
    name: 'Logo sticker 40 mm, paper',
    unit: 'piece',
    category: 'print',
    tiers: [
      { minQty: 1, unitCost: 0.45 },
      { minQty: 1500, unitCost: 0.3 },
    ],
    setupCost: 200,
    plastic: false,
    source: 'UAE supplier estimate, Dec 2026',
    estimate: true,
  },
  { key: 'clear-sticker', name: 'Clear seal sticker', unit: 'piece', category: 'print', tiers: one(0.08), setupCost: 0, plastic: true, source: 'UAE supplier estimate, Dec 2026', estimate: true },
  {
    key: 'tissue',
    name: 'Logo tissue paper sheet',
    unit: 'sheet',
    category: 'packing',
    tiers: [
      { minQty: 1, unitCost: 0.7 },
      { minQty: 1500, unitCost: 0.5 },
    ],
    setupCost: 250,
    plastic: false,
    source: 'UAE supplier estimate, Dec 2026',
    estimate: true,
  },
  {
    key: 'warranty-card',
    name: 'Printed warranty card',
    unit: 'piece',
    category: 'print',
    tiers: [
      { minQty: 1, unitCost: 1.25 },
      { minQty: 1500, unitCost: 0.85 },
    ],
    setupCost: 250,
    plastic: false,
    source: 'UAE supplier estimate, Dec 2026',
    estimate: true,
  },
  {
    key: 'paper-bag',
    name: 'Printed paper carrier bag',
    unit: 'piece',
    category: 'packing',
    tiers: [
      { minQty: 1, unitCost: 7 },
      { minQty: 1500, unitCost: 5 },
    ],
    setupCost: 600,
    plastic: false,
    source: 'UAE supplier estimate, Dec 2026',
    estimate: true,
  },
  {
    key: 'note-card',
    name: 'Printed note card',
    unit: 'piece',
    category: 'print',
    tiers: [
      { minQty: 1, unitCost: 5 },
      { minQty: 300, unitCost: 3.5 },
      { minQty: 600, unitCost: 2.75 },
      { minQty: 1200, unitCost: 2.25 },
    ],
    setupCost: 75,
    plastic: false,
    source: 'UAE supplier estimate, Dec 2026',
    estimate: true,
  },
];

export interface BoughtInPrice {
  key: string;
  name: string;
  quantity: number;
  unitCost: number;
  setupCost: number;
  /** Unit cost with the setup spread over the order. */
  unitCostWithSetup: number;
  totalCost: number;
  plastic: boolean;
  estimate: boolean;
}

const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** The cost of `quantity` of a part at the tier it falls in. */
export function priceBoughtInPart(part: BoughtInPart, quantity: number): BoughtInPrice {
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Quantity must be more than zero');
  if (!part.tiers.length) throw new Error(`${part.name} has no price`);
  const tiers = [...part.tiers].sort((a, b) => a.minQty - b.minQty);
  const tier = [...tiers].reverse().find((t) => quantity >= t.minQty) ?? tiers[0];
  const totalCost = tier.unitCost * quantity + part.setupCost;
  return {
    key: part.key,
    name: part.name,
    quantity,
    unitCost: tier.unitCost,
    setupCost: part.setupCost,
    unitCostWithSetup: round4(totalCost / quantity),
    totalCost: round4(totalCost),
    plastic: part.plastic,
    estimate: part.estimate,
  };
}

/** Lower case, letters and digits only, and each word without a plural s. */
const normalise = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .map((word) => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word))
    .join(' ');

const ALIASES: Record<string, string[]> = {
  'screen-10in': [
    '10 inch screen',
    '10 1 screen',
    '10 screen',
    'video screen 10',
    '10 inch video screen',
    '10 1 inch screen',
    '10 1 inch video screen',
    '10 video screen',
  ],
  'screen-7in': ['7 inch screen', '7 screen', 'video screen 7', '7 inch video screen', '7 video screen', 'video screen'],
  'logo-ribbon-roll': ['ribbon', 'satin ribbon', 'logo ribbon'],
  'foil-sticker': ['foil sticker', 'gold sticker', 'foiled sticker'],
  'logo-sticker-40': ['sticker', 'logo sticker', 'label'],
  'clear-sticker': ['clear sticker', 'transparent sticker', 'clear seal'],
  'microfibre-cloth-40': ['microfibre cloth', 'microfiber cloth', 'cleaning cloth', 'cloth'],
  'microfibre-cloth-15': ['lens cloth', 'glasses cloth'],
  'microfibre-pouch': ['pouch', 'microfibre pouch', 'microfiber pouch'],
  'leather-holder': ['leather holder', 'mulkiya holder', 'document holder', 'card holder'],
  'folder-leather-a4': ['leather folder', 'pu folder'],
  'closure-magnetic': ['magnet', 'magnetic closure', 'magnetic lock', 'magnetic catch'],
  'closure-push-lock': ['push lock', 'lock'],
  'qr-card-brass': ['brass card', 'metal card', 'brass qr'],
  'qr-card-foil': ['qr card'],
  tissue: ['tissue', 'tissue paper'],
  'paper-bag': ['paper bag', 'carrier bag', 'shopping bag'],
  'warranty-card': ['warranty card'],
  'note-card': ['note card', 'thank you card', 'message card'],
  brush: ['brush'],
};

/**
 * The part a phrase from an RFQ most likely means, or null. The longest
 * matching name wins, so "clear sticker" finds the clear sticker, not the
 * logo sticker.
 */
export function findBoughtInPart(phrase: string, parts: BoughtInPart[] = DEFAULT_BOUGHT_IN_PARTS): BoughtInPart | null {
  const text = ` ${normalise(phrase)} `;
  let best: { part: BoughtInPart; length: number } | null = null;
  for (const part of parts) {
    const names = [part.name, part.key.replace(/-/g, ' '), ...(ALIASES[part.key] ?? [])].map(normalise);
    for (const name of names) {
      if (name && text.includes(` ${name} `) && (!best || name.length > best.length)) {
        best = { part, length: name.length };
      }
    }
  }
  return best?.part ?? null;
}
