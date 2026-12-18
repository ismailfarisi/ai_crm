import type { RfqProductKind } from '../costing/rfq';

/**
 * Prices a packaging house has already quoted, used to catch a new price that
 * comes out lower than what the customer, or the market, has already seen.
 *
 * A benchmark is a selling price, not a cost. The check never changes a
 * price: it says which past quote the new one falls below, so a person can
 * look before it goes out.
 */
export interface PriceBenchmark {
  id: string;
  /** What was quoted, in words a salesperson recognises. */
  label: string;
  kind: RfqProductKind;
  /** Who it was quoted to, when that helps someone find the quote. */
  customer: string | null;
  /** Month of the quote, as YYYY-MM. Newer quotes lead the warning. */
  date: string;
  currency: string;
  /** Unit prices at each quantity quoted. */
  points: { quantity: number; unitPrice: number }[];
  /**
   * False for one-off pieces (a display box at AED 2,000) that are worth
   * keeping on the list but would make every normal price look low.
   */
  comparable: boolean;
  source: string;
}


/**
 * How fast a unit price falls as quantity rises when a benchmark has only one
 * point: price ∝ quantity^-0.4. Short-run packaging breaks usually fall at
 * between -0.3 and -0.5.
 */
const DEFAULT_VOLUME_SLOPE = -0.4;

/** Past this many times the nearest quoted quantity, a benchmark says nothing. */
const MAX_EXTRAPOLATION = 4;

/**
 * The unit price a benchmark implies at `quantity`, on a log-log line through
 * its points, or null when the quantity is too far from anything quoted.
 */
export function benchmarkPriceAt(benchmark: PriceBenchmark, quantity: number): number | null {
  const points = benchmark.points
    .filter((p) => p.quantity > 0 && p.unitPrice > 0)
    .sort((a, b) => a.quantity - b.quantity);
  if (!points.length || !(quantity > 0)) return null;

  const at = (a: { quantity: number; unitPrice: number }, slope: number) =>
    a.unitPrice * Math.pow(quantity / a.quantity, slope);
  const slopeBetween = (a: (typeof points)[number], b: (typeof points)[number]) =>
    Math.log(b.unitPrice / a.unitPrice) / Math.log(b.quantity / a.quantity);
  const bounded = (slope: number) => Math.min(0, Math.max(-0.8, slope));

  const first = points[0];
  const last = points[points.length - 1];

  if (quantity < first.quantity) {
    if (first.quantity / quantity > MAX_EXTRAPOLATION) return null;
    const slope = points.length > 1 ? bounded(slopeBetween(first, points[1])) : DEFAULT_VOLUME_SLOPE;
    return at(first, slope);
  }
  if (quantity > last.quantity) {
    if (quantity / last.quantity > MAX_EXTRAPOLATION) return null;
    const slope =
      points.length > 1 ? bounded(slopeBetween(points[points.length - 2], last)) : DEFAULT_VOLUME_SLOPE;
    return at(last, slope);
  }
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (quantity >= a.quantity && quantity <= b.quantity) {
      return a.quantity === b.quantity ? a.unitPrice : at(a, slopeBetween(a, b));
    }
  }
  return last.unitPrice;
}

export interface BenchmarkComparison {
  benchmark: PriceBenchmark;
  /** What the benchmark implies at the new price's quantity. */
  expectedUnitPrice: number;
}

export interface BenchmarkCheck {
  /** `below`: under at least one past quote. `none`: nothing to compare with. */
  status: 'below' | 'within' | 'none';
  /** Every past quote the price falls below, newest first. */
  below: BenchmarkComparison[];
  /** Every past quote it was compared with. */
  compared: BenchmarkComparison[];
  /** One line for the person sending the quote, or null when nothing is below. */
  message: string | null;
}

export interface BenchmarkCheckInput {
  kind: RfqProductKind | null;
  quantity: number;
  unitPrice: number;
  currency: string;
}

const money = (currency: string, value: number) =>
  `${currency} ${value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

const monthName = (date: string) => {
  const [year, month] = date.split('-').map(Number);
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return month >= 1 && month <= 12 ? `${names[month - 1]} ${year}` : date;
};

/**
 * Compares a new unit price with past quotes for the same kind of product.
 *
 * `tolerance` lets a price sit a little under a benchmark without a warning,
 * since sizes and finishes never match exactly: 0.05 warns 5% under.
 */
export function checkPriceAgainstBenchmarks(
  input: BenchmarkCheckInput,
  benchmarks: PriceBenchmark[],
  tolerance = 0.05,
): BenchmarkCheck {
  const empty: BenchmarkCheck = { status: 'none', below: [], compared: [], message: null };
  if (!input.kind || !(input.unitPrice > 0) || !(input.quantity > 0)) return empty;

  const compared: BenchmarkComparison[] = [];
  for (const benchmark of benchmarks) {
    if (!benchmark.comparable || benchmark.kind !== input.kind) continue;
    if (benchmark.currency !== input.currency) continue;
    const expected = benchmarkPriceAt(benchmark, input.quantity);
    if (expected === null) continue;
    compared.push({ benchmark, expectedUnitPrice: Math.round(expected * 100) / 100 });
  }
  if (!compared.length) return empty;

  const newestFirst = (a: BenchmarkComparison, b: BenchmarkComparison) =>
    b.benchmark.date.localeCompare(a.benchmark.date) || b.expectedUnitPrice - a.expectedUnitPrice;
  const below = compared
    .filter((c) => input.unitPrice < c.expectedUnitPrice * (1 - tolerance))
    .sort(newestFirst);

  if (!below.length) return { status: 'within', below, compared, message: null };

  const lead = below[0];
  const quantity = input.quantity.toLocaleString('en-US');
  const others = below.length > 1 ? ` It is also below ${below.length - 1} other past quote${below.length > 2 ? 's' : ''}.` : '';
  const who = lead.benchmark.customer ? `${lead.benchmark.customer}, ` : '';
  const message =
    `${money(input.currency, input.unitPrice)} at ${quantity} is below a past quote: ` +
    `${lead.benchmark.label} (${who}${monthName(lead.benchmark.date)}) works out at ` +
    `${money(input.currency, lead.expectedUnitPrice)} at ${quantity}.${others}`;

  return { status: 'below', below, compared, message };
}
