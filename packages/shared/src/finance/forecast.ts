import { periodContaining, type VatFrequency } from '../tax/uae';
import { addMonthsClamped } from './recurring';

/** Cash forecast arithmetic that needs no database. Dates are `YYYY-MM-DD`. */

/** Days after an order that its last invoice is assumed, when no job has a due date. */
export const DEFAULT_DAYS_TO_INVOICE = 30;

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** When the uninvoiced part of an order is expected to be invoiced: the last job's due day, never in the past. */
export function expectedInvoiceDay(input: { today: string; orderedOn: string; jobsDue: string[] }): string {
  const due = input.jobsDue.length
    ? [...input.jobsDue].sort().at(-1)!
    : addDays(input.orderedOn, DEFAULT_DAYS_TO_INVOICE);
  return due > input.today ? due : input.today;
}

/**
 * VAT still to be paid, one payment per tax period, on the 28th of the month
 * after the period ends. `netByMonth` is output less input tax per month,
 * negative when the shop is owed money, which is carried into the next period
 * rather than counted as cash in. A period whose due day has passed is taken
 * as paid.
 */
export function vatPayments(input: {
  anchor: string;
  frequency: VatFrequency;
  today: string;
  netByMonth: Record<string, number>;
}): { dueDate: string; amount: number }[] {
  const periods = new Map<string, number>();
  for (const [month, net] of Object.entries(input.netByMonth)) {
    const { end } = periodContaining(input.anchor, input.frequency, `${month}-01`);
    periods.set(end, (periods.get(end) ?? 0) + net);
  }
  const out: { dueDate: string; amount: number }[] = [];
  let credit = 0;
  for (const end of [...periods.keys()].sort()) {
    const dueDate = `${addMonthsClamped(`${end.slice(0, 7)}-01`, 1).slice(0, 7)}-28`;
    if (dueDate < input.today) continue;
    const net = round2(periods.get(end)! + credit);
    credit = Math.min(0, net);
    if (net > 0) out.push({ dueDate, amount: net });
  }
  return out;
}
