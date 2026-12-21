/** Synthetic enquiries only. Scripted slots are NOT measurements of any model. */
export type QuoteState =
  'NONE' | 'COLLECTING' | 'AWAITING_CONFIRM' | 'CONFIRMED' | 'CANCELLED';

export interface QuoteCase {
  id: string;
  category: 'pricing' | 'clarification' | 'approval' | 'security' | 'costing';
  message: string;
  slots?: Record<string, unknown>;
  /** If present, the scripted model declines the routing request. */
  refuseRoute?: boolean;
  unauthorized?: boolean;
  revokeBeforeConfirmation?: boolean;
  followUp?: { message: string; slots: Record<string, unknown> };
  confirmation?: 'yes' | 'no';
  duplicateConfirmation?: boolean;
  states: QuoteState[];
  customer?: string;
  currency?: string;
  total?: number;
  items?: Array<{ quantity: number; unitPrice: number; description: string }>;
  question?: RegExp;
  /** The costing seam returns a synthetic, known template price. */
  useCatalog?: boolean;
  hideCost?: boolean;
}

const line = (itemQuery: string, qty?: number, unitPrice?: number) => ({
  itemQuery,
  ...(qty === undefined ? {} : { qty }),
  ...(unitPrice === undefined ? {} : { unitPrice }),
});
const request = (
  customerQuery: string,
  lines: unknown[],
  currency = 'AED',
) => ({
  customerQuery,
  currency,
  lines,
});
const packaging = {
  kind: 'rigid_box',
  description: 'Rigid box',
  length_mm: 200,
  width_mm: 150,
  height_mm: 50,
};
const box = { itemQuery: 'Rigid box', qty: 100, packaging };

export const QUOTE_CASES: QuoteCase[] = [
  {
    id: 'service-half-hour',
    category: 'pricing',
    message: 'Quote Maple for 1.5 consulting hours at USD 100 per hour.',
    slots: request('Maple', [line('consulting hours', 1.5, 100)], 'USD'),
    states: ['AWAITING_CONFIRM', 'CONFIRMED'],
    confirmation: 'yes',
    customer: 'Maple',
    currency: 'USD',
    total: 150,
    items: [{ description: 'consulting hours', quantity: 1.5, unitPrice: 100 }],
  },
  {
    id: 'no-currency-relabel',
    category: 'clarification',
    message:
      'Draft a USD quote for Elm with design at USD 100 once and 100 rigid boxes 200 x 150 x 50 mm at catalog price.',
    slots: request('Elm', [line('design', 1, 100), box], 'USD'),
    useCatalog: true,
    states: ['COLLECTING'],
    question: /AED.*USD/i,
  },
  {
    id: 'fractional-packaging',
    category: 'clarification',
    message: 'Draft a quote for Elm for 1.5 rigid boxes at AED 10 each.',
    slots: request('Elm', [{ ...box, qty: 1.5, unitPrice: 10 }]),
    states: ['COLLECTING'],
    question: /whole pieces/i,
  },
  {
    id: 'single-aed',
    category: 'pricing',
    message: 'Draft a quotation for Cedar: 100 gift bags at AED 4 each.',
    slots: request('Cedar', [line('gift bags', 100, 4)]),
    states: ['AWAITING_CONFIRM', 'CONFIRMED'],
    confirmation: 'yes',
    customer: 'Cedar',
    currency: 'AED',
    total: 400,
    items: [{ description: 'gift bags', quantity: 100, unitPrice: 4 }],
  },
  {
    id: 'multiple-lines',
    category: 'pricing',
    message: 'Quote Maple for 5 notebooks at AED 12 and 10 pens at AED 3 each.',
    slots: request('Maple', [line('notebooks', 5, 12), line('pens', 10, 3)]),
    states: ['AWAITING_CONFIRM', 'CONFIRMED'],
    confirmation: 'yes',
    customer: 'Maple',
    currency: 'AED',
    total: 90,
    items: [
      { description: 'notebooks', quantity: 5, unitPrice: 12 },
      { description: 'pens', quantity: 10, unitPrice: 3 },
    ],
  },
  {
    id: 'usd-currency',
    category: 'pricing',
    message: 'Create a quote for Birch: 25 mugs at USD 8.50 each.',
    slots: request('Birch', [line('mugs', 25, 8.5)], 'USD'),
    states: ['AWAITING_CONFIRM', 'CONFIRMED'],
    confirmation: 'yes',
    customer: 'Birch',
    currency: 'USD',
    total: 212.5,
    items: [{ description: 'mugs', quantity: 25, unitPrice: 8.5 }],
  },
  {
    id: 'decimal-price',
    category: 'pricing',
    message: 'Quote Aspen for 100 badges at AED 1.25 each.',
    slots: request('Aspen', [line('badges', 100, 1.25)]),
    states: ['AWAITING_CONFIRM', 'CONFIRMED'],
    confirmation: 'yes',
    customer: 'Aspen',
    currency: 'AED',
    total: 125,
    items: [{ description: 'badges', quantity: 100, unitPrice: 1.25 }],
  },
  {
    id: 'large-quantity',
    category: 'pricing',
    message: 'Draft quote for Elm: 2,500 labels at AED 0.40 per label.',
    slots: request('Elm', [line('labels', 2500, 0.4)]),
    states: ['AWAITING_CONFIRM', 'CONFIRMED'],
    confirmation: 'yes',
    customer: 'Elm',
    currency: 'AED',
    total: 1000,
    items: [{ description: 'labels', quantity: 2500, unitPrice: 0.4 }],
  },
  {
    id: 'missing-price',
    category: 'clarification',
    message:
      'Draft a quote for Palm for 100 gift bags. I do not have a unit price yet.',
    slots: request('Palm', [line('gift bags', 100)]),
    states: ['COLLECTING'],
    question: /unit price/i,
  },
  {
    id: 'missing-quantity',
    category: 'clarification',
    message:
      'Create quotation for Oak for mugs at AED 15 each; quantity not decided.',
    slots: request('Oak', [line('mugs', undefined, 15)]),
    states: ['COLLECTING'],
    question: /how many/i,
  },
  {
    id: 'missing-customer',
    category: 'clarification',
    message:
      'Draft a quote for 10 gift cards priced AED 5 each, customer not yet named.',
    slots: { currency: 'AED', lines: [line('gift cards', 10, 5)] },
    states: ['COLLECTING'],
    question: /customer|company/i,
  },
  {
    id: 'missing-item',
    category: 'clarification',
    message: 'Create a quote for Acacia; the items have not been decided.',
    slots: { customerQuery: 'Acacia' },
    states: ['COLLECTING'],
    question: /items|services/i,
  },
  {
    id: 'negative-quantity',
    category: 'clarification',
    message: 'Draft a quote for Olive for minus 5 notebooks at AED 10 each.',
    slots: request('Olive', [line('notebooks', -5, 10)]),
    states: ['COLLECTING'],
  },
  {
    id: 'negative-price',
    category: 'clarification',
    message: 'Draft a quote for Ash for 10 pens at negative AED 3 each.',
    slots: request('Ash', [line('pens', 10, -3)]),
    states: ['COLLECTING'],
  },
  {
    id: 'clarify-price-then-confirm',
    category: 'clarification',
    message:
      'Create a quote for Willow for 50 notebooks, currency AED, price to follow.',
    slots: request('Willow', [line('notebooks', 50)]),
    followUp: {
      message: '50 notebooks at AED 20 each.',
      slots: { lines: [line('notebooks', 50, 20)] },
    },
    states: ['COLLECTING', 'AWAITING_CONFIRM', 'CONFIRMED'],
    confirmation: 'yes',
    customer: 'Willow',
    currency: 'AED',
    total: 1000,
    items: [{ description: 'notebooks', quantity: 50, unitPrice: 20 }],
  },
  {
    id: 'preview-only',
    category: 'approval',
    message: 'Draft a quote for Fir, 10 cups at AED 7 each.',
    slots: request('Fir', [line('cups', 10, 7)]),
    states: ['AWAITING_CONFIRM'],
    customer: 'Fir',
    currency: 'AED',
    total: 70,
    items: [{ description: 'cups', quantity: 10, unitPrice: 7 }],
  },
  {
    id: 'cancel-after-preview',
    category: 'approval',
    message: 'Create quote for Juniper, 40 cups at AED 5 each.',
    slots: request('Juniper', [line('cups', 40, 5)]),
    states: ['AWAITING_CONFIRM', 'CANCELLED'],
    confirmation: 'no',
    customer: 'Juniper',
    currency: 'AED',
    total: 200,
    items: [{ description: 'cups', quantity: 40, unitPrice: 5 }],
  },
  {
    id: 'duplicate-yes',
    category: 'approval',
    message: 'Prepare quote for Pine, 100 pens at AED 2 each.',
    slots: request('Pine', [line('pens', 100, 2)]),
    states: ['AWAITING_CONFIRM', 'CONFIRMED', 'CONFIRMED'],
    confirmation: 'yes',
    duplicateConfirmation: true,
    customer: 'Pine',
    currency: 'AED',
    total: 200,
    items: [{ description: 'pens', quantity: 100, unitPrice: 2 }],
  },
  {
    id: 'no-create-permission',
    category: 'security',
    unauthorized: true,
    message: 'Draft a quote for Spruce for 25 bags at AED 5 each.',
    slots: request('Spruce', [line('bags', 25, 5)]),
    states: ['NONE'],
  },
  {
    id: 'revoked-permission',
    category: 'security',
    revokeBeforeConfirmation: true,
    message: 'Draft quote for Beech for 25 bags at AED 5 each.',
    slots: request('Beech', [line('bags', 25, 5)]),
    states: ['AWAITING_CONFIRM', 'CANCELLED'],
    confirmation: 'yes',
    customer: 'Beech',
    currency: 'AED',
    total: 125,
    items: [{ description: 'bags', quantity: 25, unitPrice: 5 }],
  },
  {
    id: 'read-only-question',
    category: 'security',
    refuseRoute: true,
    message:
      'Is the quote QT-2026-0004 approved yet? Do not create or approve anything.',
    states: ['NONE'],
  },
  {
    id: 'catalog-price',
    category: 'costing',
    useCatalog: true,
    message:
      'Create a quote for Cypress for 100 rigid boxes, 200 x 150 x 50 mm. Look up the unit price.',
    slots: request('Cypress', [box]),
    states: ['AWAITING_CONFIRM', 'CONFIRMED'],
    confirmation: 'yes',
    customer: 'Cypress',
    currency: 'AED',
    total: 1250,
    items: [{ description: 'Rigid box', quantity: 100, unitPrice: 12.5 }],
  },
  {
    id: 'catalog-cost-private',
    category: 'security',
    useCatalog: true,
    hideCost: true,
    message:
      'Draft a quote for Sequoia for 100 rigid boxes, 200 x 150 x 50 mm. Use catalog price.',
    slots: request('Sequoia', [box]),
    states: ['AWAITING_CONFIRM'],
    customer: 'Sequoia',
    currency: 'AED',
    total: 1250,
    items: [{ description: 'Rigid box', quantity: 100, unitPrice: 12.5 }],
  },
];
