import { z } from 'zod';
import { RFQ_PRODUCT_KINDS } from '../costing/rfq';
import type { RfqProductKind } from '../costing/rfq';
import type { PriceBenchmark } from './benchmarks';
import { DEFAULT_BOUGHT_IN_PARTS, type BoughtInPart } from './bought-in';
import { DEFAULT_HOUSE_RULES, type HouseRules } from './house-rules';
import { QUOTE_REPLY_TERMS, quoteTermsText, type QuoteReplyTerms } from './reply-template';

/**
 * A shop's own way of quoting, kept with its costing policy: the rules it
 * keeps, prices it quoted before the CRM, the terms every reply carries, the
 * parts it buys in, and the inbox addresses that are its own.
 *
 * Nothing here is shared between shops. The defaults are generic; a shop
 * fills in its own from the costing settings.
 */
export interface QuotingPlaybook {
  houseRules: HouseRules;
  /** Past quotes the CRM did not send. Quotes it sent are read from the quotes table. */
  benchmarks: PriceBenchmark[];
  replyTerms: QuoteReplyTerms;
  boughtInParts: BoughtInPart[];
  enquiries: {
    /** Addresses or domains that are the shop's own, e.g. "example.com". */
    ownAddresses: string[];
    /** Days a request may wait before it counts as overdue. */
    slaDays: number;
    /** Draft a costed quote from each new RFQ email, for a person to check. */
    autoDraft: boolean;
  };
}

export const DEFAULT_QUOTING_PLAYBOOK: QuotingPlaybook = {
  houseRules: DEFAULT_HOUSE_RULES,
  benchmarks: [],
  replyTerms: QUOTE_REPLY_TERMS,
  boughtInParts: DEFAULT_BOUGHT_IN_PARTS,
  enquiries: { ownAddresses: [], slaDays: 2, autoDraft: true },
};

const money = z.number().nonnegative().max(10_000_000);
const shortText = z.string().trim().max(300);

export const houseRulesSchema = z.object({
  noStandaloneMailer: z.boolean(),
  flagPlastics: z.boolean(),
  coreMaterials: z.array(z.string().trim().min(1).max(60)).max(20),
  wording: z.object({
    mailer: shortText.nullable(),
    plastics: shortText.nullable(),
    core: shortText.nullable(),
  }),
});

export const priceBenchmarkSchema = z.object({
  id: z.string().trim().min(1).max(100),
  label: shortText.min(1),
  kind: z.enum(RFQ_PRODUCT_KINDS),
  customer: z.string().trim().max(120).nullable(),
  date: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM'),
  currency: z.string().length(3),
  points: z
    .array(z.object({ quantity: z.number().int().positive(), unitPrice: money.positive() }))
    .min(1)
    .max(12),
  comparable: z.boolean(),
  source: shortText,
});

export const quoteReplyTermsSchema = z.object({
  sampleLeadTime: z.string().trim().min(1).max(120),
  productionLeadTime: z.string().trim().min(1).max(120),
  payment: z.string().trim().min(1).max(200),
  validityDays: z.number().int().min(1).max(365),
  taxNote: shortText,
  deliveryNote: shortText,
});

export const boughtInPartSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]{1,60}$/, 'Lower-case letters, digits and dashes'),
  name: z.string().trim().min(1).max(120),
  unit: z.string().trim().min(1).max(30),
  category: z.enum(['electronics', 'trim', 'print', 'closure', 'textile', 'leather', 'packing']),
  tiers: z
    .array(z.object({ minQty: z.number().int().positive(), unitCost: money }))
    .min(1)
    .max(10),
  setupCost: money,
  plastic: z.boolean(),
  source: shortText,
  estimate: z.boolean(),
});

const ownAddress = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(@?[a-z0-9.-]+\.[a-z]{2,}|[^\s@]+@[a-z0-9.-]+\.[a-z]{2,})$/, 'An email address or a domain');

export const quotingPlaybookSchema = z.object({
  houseRules: houseRulesSchema,
  benchmarks: z.array(priceBenchmarkSchema).max(500),
  replyTerms: quoteReplyTermsSchema,
  boughtInParts: z.array(boughtInPartSchema).max(300),
  enquiries: z.object({
    ownAddresses: z.array(ownAddress).max(20),
    slaDays: z.number().int().min(0).max(60),
    /**
     * Read each new RFQ email as it arrives and draft a costed quote for a
     * person to check. Nothing is sent to the customer.
     */
    autoDraft: z.boolean().default(true),
  }),
});

/** A partial update: each section given replaces that section whole. */
export const updateQuotingPlaybookSchema = quotingPlaybookSchema.partial();
export type UpdateQuotingPlaybookPayload = z.output<typeof updateQuotingPlaybookSchema>;

/**
 * The playbook as stored, with defaults for any section not set. A stored
 * section that no longer parses falls back to the default rather than
 * breaking quoting.
 */
export function resolveQuotingPlaybook(stored: unknown): QuotingPlaybook {
  const record = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
  const pick = <K extends keyof QuotingPlaybook>(key: K, schema: z.ZodTypeAny): QuotingPlaybook[K] => {
    const parsed = schema.safeParse(record[key]);
    return parsed.success ? (parsed.data as QuotingPlaybook[K]) : DEFAULT_QUOTING_PLAYBOOK[key];
  };
  return {
    houseRules: pick('houseRules', houseRulesSchema),
    benchmarks: pick('benchmarks', z.array(priceBenchmarkSchema)),
    replyTerms: pick('replyTerms', quoteReplyTermsSchema),
    boughtInParts: pick('boughtInParts', z.array(boughtInPartSchema)),
    enquiries: pick('enquiries', quotingPlaybookSchema.shape.enquiries),
  };
}

/** Which kind of item a template prices, so a sent quote line can be a benchmark. */
export function kindForTemplateKey(templateKey: string | null | undefined): RfqProductKind | null {
  switch (templateKey) {
    case 'rigid-cylinder':
      return 'rigid_cylinder';
    case 'rigid-box':
    case 'handmade-rigid-box':
      return 'rigid_box';
    case 'eflute-mailer':
      return 'shipping_mailer';
    case 'folded-card':
      return 'folded_card';
    case 'rsc-carton':
      return 'carton';
    case 'paper-bag':
      return 'paper_bag';
    case 'fabric-bag':
      return 'fabric_bag';
    case 'label-run':
      return 'label';
    case 'bought-in-item':
      return 'bought_in';
    default:
      return null;
  }
}

/**
 * The terms block a quote prints when it has none of its own: the playbook's
 * reply terms, but only once the shop has set them. The generic defaults are
 * for drafting replies, not for printing on a customer's quote unasked.
 */
export function playbookQuoteTermsText(stored: unknown): string | null {
  const record = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : null;
  if (!record || record.replyTerms == null) return null;
  const parsed = quoteReplyTermsSchema.safeParse(record.replyTerms);
  return parsed.success ? quoteTermsText(parsed.data) || null : null;
}
