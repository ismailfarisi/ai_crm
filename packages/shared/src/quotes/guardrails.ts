import type { OverheadRateBasis } from '../costing/overhead';
import { calculateQuoteTotals, isPricedQuoteLine, quoteLineSubtotal, type QuoteLineItem, type QuoteTotals } from './types';

/**
 * Commercial floors a tenant sets on its own quoting.
 *
 * One row per tenant. `enforce` is off until someone configures it, so
 * turning the costing engine on does not retroactively block quotes that
 * were fine yesterday.
 */
export interface CostingPolicy {
  /** Minimum acceptable margin as a fraction of the untaxed subtotal, 0-1. */
  minMarginPct: number;
  /** Maximum discount on any single line, 0-100. */
  maxDiscountPct: number;
  /**
   * Whether a line with no cost snapshot (typed by hand) blocks approval.
   * A quote whose margin is unknown is not the same as one that is healthy.
   */
  requireKnownCost: boolean;
  enforce: boolean;
  /**
   * How far a job's actual cost may pass its quoted cost before the order is
   * flagged as over budget, as a fraction: 0.1 warns at 10% over.
   */
  overBudgetAlertPct?: number;
  /**
   * The shop-wide overhead rate on direct cost, 0-1. Templates that do not
   * set their own overhead use it, and so should any other costing that adds
   * overhead (quick costing of hand-typed lines). 0 until the owner sets it.
   */
  defaultOverheadPct: number;
  /**
   * The margin aimed for on goods bought and resold, 0-1. The one figure behind
   * the buy and resell form, the product list's suggested price and the trading
   * template. Null until the owner sets it: the form then aims for
   * `minMarginPct` and the template keeps its own rate.
   */
  tradeMarginPct?: number | null;
  /** Overhead on goods bought and resold, 0-1. Null: `defaultOverheadPct`. */
  tradeOverheadPct?: number | null;
  /**
   * The billing schedule a new quote starts with, as a `BILLING_PRESETS` key.
   * 'full' (the default) invoices everything when the customer accepts.
   */
  defaultBillingPreset?: string;
  /** Where the shop rate came from; absent for callers that only need the floors. */
  defaultOverhead?: ShopOverheadRateInfo;
}

/** How the shop-wide overhead rate was set, so it can explain itself. */
export interface ShopOverheadRateInfo {
  /** `BOOKS`: accepted from the suggestion. `TYPED`: entered by hand. `null`: never set. */
  source: 'BOOKS' | 'TYPED' | 'STARTER' | null;
  setAt: string | null;
  /** The figures behind a rate accepted from the books. */
  basis: OverheadRateBasis | null;
  /** The owner chose to ignore the suggestion from the books. */
  suggestionHidden: boolean;
}

export const DEFAULT_COSTING_POLICY: CostingPolicy = {
  minMarginPct: 0.2,
  maxDiscountPct: 20,
  requireKnownCost: false,
  enforce: false,
  overBudgetAlertPct: 0.1,
  defaultOverheadPct: 0,
  tradeMarginPct: null,
  tradeOverheadPct: null,
  defaultBillingPreset: 'full',
};

export type GuardrailCode =
  | 'MARGIN_BELOW_FLOOR'
  | 'DISCOUNT_ABOVE_CAP'
  | 'COST_UNKNOWN'
  | 'LINE_BELOW_COST'
  | 'SUPPLIER_PRICE_MISSING';

export interface GuardrailViolation {
  code: GuardrailCode;
  /** Written for the person who has to act on it, not for a log. */
  message: string;
  /** Present when the violation belongs to one line rather than the quote. */
  lineId?: string;
  actual: number;
  limit: number;
  /**
   * Whether it stops approval. `false` while the tenant's policy is not
   * enforced: the problem is still reported, as a warning, so a thin quote is
   * never invisible. Absent on violations from older callers: blocking.
   * A line sold below its cost and a missing supplier price block either way.
   */
  blocking?: boolean;
}

const asPercent = (fraction: number): string => `${(fraction * 100).toFixed(1)}%`;

/**
 * Checks a quote against its tenant's policy.
 *
 * Pure and shared so the editor can warn as the user types and the API can
 * refuse on save with exactly the same reasoning — the browser copy is a
 * convenience, the server copy is the rule.
 */
export function evaluateGuardrails(
  items: QuoteLineItem[],
  totals: QuoteTotals,
  policy: CostingPolicy,
): GuardrailViolation[] {
  // Always evaluated: `enforce` only decides whether what is found blocks
  // approval or is shown as a warning.
  const violations: GuardrailViolation[] = [];
  // These two are not a matter of policy, so they block whatever it says.
  const always: GuardrailViolation[] = [...linesMissingPrice(items), ...linesBelowCost(items)];

  for (const item of items || []) {
    if (item.type !== 'product') continue;

    const discount = Number(item.discount) || 0;
    if (discount > policy.maxDiscountPct) {
      violations.push({
        code: 'DISCOUNT_ABOVE_CAP',
        message: `"${item.description || 'Untitled line'}" is discounted ${discount}%, above the ${policy.maxDiscountPct}% cap`,
        lineId: item.id,
        actual: discount,
        limit: policy.maxDiscountPct,
      });
    }
  }

  // Only meaningful once something is actually priced.
  if (totals.subtotalAmount > 0) {
    if (policy.requireKnownCost && !totals.hasCompleteCost) {
      violations.push({
        code: 'COST_UNKNOWN',
        message:
          'Some lines have no cost, so the margin on this quote cannot be verified. Add them from the catalog, or work out their cost on the line.',
        actual: 0,
        limit: 0,
      });
    }

    // Tooling billed in full on its own line passes through at cost and is
    // never margin (see the costing engine), so it must not drag the quote
    // under the floor: the floor is checked on everything else. Only a line
    // billed at or above its cost is set aside, so one cannot hide a loss.
    const passThrough = (items || []).filter(isToolingPassThrough);
    const margin = passThrough.length
      ? calculateQuoteTotals(items.filter((item) => !passThrough.includes(item)))
      : totals;

    // A quote with unknown cost reports an overstated margin, so checking it
    // against the floor would pass something nobody has actually verified.
    const marginIsTrustworthy = totals.hasCompleteCost;
    if (marginIsTrustworthy && margin.subtotalAmount > 0 && margin.marginPct < policy.minMarginPct) {
      violations.push({
        code: 'MARGIN_BELOW_FLOOR',
        message: `Margin is ${asPercent(margin.marginPct)}, below the ${asPercent(policy.minMarginPct)} floor`,
        actual: margin.marginPct,
        limit: policy.minMarginPct,
      });
    }
  }

  return [
    ...always.map((violation) => ({ ...violation, blocking: true })),
    ...violations.map((violation) => ({ ...violation, blocking: policy.enforce })),
  ];
}

const lineName = (item: QuoteLineItem): string => `"${item.description || 'Untitled line'}"`;

/** Lines whose template was never told what the supplier charges. */
function linesMissingPrice(items: QuoteLineItem[]): GuardrailViolation[] {
  return (items || [])
    .filter((item) => isPricedQuoteLine(item) && item.missingPrices?.length)
    .map((item) => ({
      code: 'SUPPLIER_PRICE_MISSING',
      message: `${lineName(item)} has no ${item.missingPrices!.map((label) => label.toLowerCase()).join(' or ')}, so nobody knows what it costs. Add the line again with that price.`,
      lineId: item.id,
      actual: 0,
      limit: 0,
    }));
}

/**
 * Lines sold for less than they cost. A healthy line beside one hides it: the
 * quote's own margin still clears the floor.
 *
 * Tooling billed on its own line is judged together with the product it is
 * for, since a shop may carry part of a die in the piece price. A line given
 * away (no price at all) is a choice everyone can see, so it is left to the
 * margin of the whole quote.
 */
function linesBelowCost(items: QuoteLineItem[]): GuardrailViolation[] {
  const priced = (items || []).filter(isPricedQuoteLine);
  const ids = new Set(priced.map((item) => item.id));
  const parentOf = (item: QuoteLineItem) =>
    item.toolingForLineId && ids.has(item.toolingForLineId) ? item.toolingForLineId : item.id;

  return priced.flatMap((item): GuardrailViolation[] => {
    if (parentOf(item) !== item.id) return [];
    const group = priced.filter((other) => parentOf(other) === item.id);
    const costs = group.map((line) => (line.cost ? Number(line.cost.totalCost) : NaN));
    if (!costs.every(Number.isFinite)) return [];
    const cost = costs.reduce((sum, value) => sum + value, 0);
    const subtotal = group.reduce((sum, line) => sum + quoteLineSubtotal(line), 0);
    if (!(subtotal > 0) || subtotal >= cost - 0.01) return [];
    const margin = (subtotal - cost) / subtotal;
    return [
      {
        code: 'LINE_BELOW_COST',
        message: `${lineName(item)} is priced below what it costs: ${asPercent(margin)} margin`,
        lineId: item.id,
        actual: margin,
        limit: 0,
      },
    ];
  });
}

/** The violations that stop approval; the rest are warnings. */
export function blockingQuoteViolations(violations: GuardrailViolation[]): GuardrailViolation[] {
  return violations.filter((violation) => violation.blocking !== false);
}

/**
 * The violations nobody can sign off, whatever they are allowed to approve:
 * there is no margin to accept while a supplier's price is unknown.
 */
export function unwaivableQuoteViolations(violations: GuardrailViolation[]): GuardrailViolation[] {
  return violations.filter((violation) => violation.code === 'SUPPLIER_PRICE_MISSING');
}

/** A line billing a template line's tooling at cost, not below it. */
function isToolingPassThrough(item: QuoteLineItem): boolean {
  if (!item.toolingForLineId || item.type !== 'product' || !item.cost) return false;
  const cost = Number(item.cost.totalCost);
  return Number.isFinite(cost) && cost > 0 && quoteLineSubtotal(item) >= cost - 0.005;
}

/** True when nothing blocks this quote from being approved as it stands. */
export function isWithinPolicy(violations: GuardrailViolation[]): boolean {
  return blockingQuoteViolations(violations).length === 0;
}
