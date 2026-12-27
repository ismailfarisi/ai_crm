import type { OverheadRateBasis } from '../costing/overhead';
import { calculateQuoteTotals, quoteLineSubtotal, type QuoteLineItem, type QuoteTotals } from './types';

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
  defaultBillingPreset: 'full',
};

export type GuardrailCode = 'MARGIN_BELOW_FLOOR' | 'DISCOUNT_ABOVE_CAP' | 'COST_UNKNOWN';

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

  return violations.map((violation) => ({ ...violation, blocking: policy.enforce }));
}

/** The violations that stop approval; the rest are warnings. */
export function blockingQuoteViolations(violations: GuardrailViolation[]): GuardrailViolation[] {
  return violations.filter((violation) => violation.blocking !== false);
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
