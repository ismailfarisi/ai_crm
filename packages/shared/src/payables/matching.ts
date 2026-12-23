import type { JournalLineInput, LedgerRole } from '../finance/ledger';
import { LEDGER_ROLES } from '../finance/ledger';
import { expenseCategoryRole, normaliseExpenseCategory } from '../finance/expense-categories';
import { monthsTouched } from '../finance/recurring';
import { documentDay } from '../platform/dates';

/**
 * Supplier bills: three-way matching, the journal a bill posts, and aging.
 *
 * Pure and shared so the bill entry screen shows the same match result and
 * the same journal the API will store, before anyone approves anything.
 */

export type BillStatus =
  | 'DRAFT'
  | 'APPROVED'
  | 'PARTIALLY_PAID'
  | 'PAID'
  | 'DISPUTED'
  | 'CANCELLED';

export const BILL_STATUSES: BillStatus[] = [
  'DRAFT',
  'APPROVED',
  'PARTIALLY_PAID',
  'PAID',
  'DISPUTED',
  'CANCELLED',
];

/**
 * - `MATCHED`: every order-linked line agrees with what was ordered and received.
 * - `VARIANCE`: at least one line bills more than arrived, or at a price outside tolerance.
 * - `UNMATCHED`: no line is linked to an order (a utility bill, a one-off service).
 */
export type BillMatchStatus = 'MATCHED' | 'VARIANCE' | 'UNMATCHED';

export type LineVarianceCode = 'QTY_EXCEEDS_RECEIVED' | 'PRICE_OUTSIDE_TOLERANCE';

export interface LineVariance {
  code: LineVarianceCode;
  /** Written for whoever has to chase the supplier. */
  message: string;
  actual: number;
  limit: number;
  /**
   * Whether `bill:approve_variance` may accept it.
   *
   * A price difference is a commercial judgement someone senior can make. A
   * quantity beyond what arrived and has not already been billed is not: it is
   * either goods that are not in the building or goods already paid for, and no
   * permission turns that into a correct bill. The fix is a receipt or a credit
   * note, never an override.
   */
  overridable: boolean;
}

const round = (value: number, dp: number): number => {
  const factor = 10 ** dp;
  return Math.round((value + Number.EPSILON) * factor) / factor;
};
const money = (v: number) => round(v, 2);
const cost = (v: number) => round(v, 4);

export interface BillLineForMatch {
  description: string;
  qty: number;
  unitCost: number;
  /** Present when the line bills goods from a purchase order. */
  orderLine?: {
    unitCost: number;
    qtyReceived: number;
    /** Already billed on other, non-cancelled bills. */
    qtyBilledElsewhere: number;
  } | null;
}

/**
 * The three-way match for one line: order, receipt, bill.
 *
 * Quantity: a supplier may bill what arrived, never more. There is no
 * tolerance on quantity — billing for goods that are not in the building is
 * the fraud-shaped case the whole check exists for.
 *
 * Price: a bill may drift from the ordered price by the tenant's tolerance,
 * because carriage surcharges and rounding are routine. Outside it, the bill
 * still records what the supplier asked for, but it cannot be approved
 * without someone who may accept the difference.
 */
export function evaluateLineMatch(
  line: BillLineForMatch,
  tolerancePct: number,
): LineVariance[] {
  const order = line.orderLine;
  if (!order) return [];

  const variances: LineVariance[] = [];

  const billable = round(order.qtyReceived - order.qtyBilledElsewhere, 4);
  if (round(line.qty, 4) > billable) {
    variances.push({
      code: 'QTY_EXCEEDS_RECEIVED',
      message:
        billable <= 0
          ? `"${line.description}" has nothing left to bill — everything received is already on another bill`
          : `"${line.description}" bills ${line.qty}, but only ${billable} has been received and not yet billed`,
      actual: line.qty,
      limit: billable,
      overridable: false,
    });
  }

  const tolerance = Math.max(0, tolerancePct);
  const ceiling = cost(order.unitCost * (1 + tolerance));
  if (cost(line.unitCost) > ceiling) {
    const pct = order.unitCost > 0 ? ((line.unitCost - order.unitCost) / order.unitCost) * 100 : 0;
    variances.push({
      code: 'PRICE_OUTSIDE_TOLERANCE',
      message: `"${line.description}" is billed at ${line.unitCost.toFixed(4)}, ${pct.toFixed(1)}% above the ordered ${order.unitCost.toFixed(4)} (tolerance ${(tolerance * 100).toFixed(1)}%)`,
      actual: cost(line.unitCost),
      limit: ceiling,
      overridable: true,
    });
  }

  // Billed *below* the order price is not a variance: paying less than agreed
  // is never the problem a three-way match is there to catch.
  return variances;
}

export function summariseMatch(
  lines: BillLineForMatch[],
  tolerancePct: number,
): { status: BillMatchStatus; variances: (LineVariance & { lineIndex: number })[] } {
  const linked = lines.filter((l) => l.orderLine);
  if (linked.length === 0) return { status: 'UNMATCHED', variances: [] };

  const variances = lines.flatMap((line, lineIndex) =>
    evaluateLineMatch(line, tolerancePct).map((v) => ({ ...v, lineIndex })),
  );
  return { status: variances.length > 0 ? 'VARIANCE' : 'MATCHED', variances };
}

/* ------------------------------------------------------------------ *
 * Posting
 * ------------------------------------------------------------------ */

export interface BillLineForPosting {
  description: string;
  qty: number;
  unitCost: number;
  /** The ordered unit cost — what GRNI was credited at when the goods arrived. */
  orderUnitCost?: number | null;
  /** Expense category for a line with no order; picks the account. */
  category?: string | null;
  /** When both are set and span more than one calendar month, the line is booked to prepaid and released monthly. */
  servicePeriodStart?: string | null;
  servicePeriodEnd?: string | null;
  /**
   * Duty, freight or clearing on goods already received against another
   * purchase order. Debits inventory ("Landed cost"); approval then spreads it
   * over that order's stock and expenses the part already used.
   */
  landedCost?: boolean;
}

export function isSpread(line: { servicePeriodStart?: string | null; servicePeriodEnd?: string | null }): boolean {
  return Boolean(line.servicePeriodStart && line.servicePeriodEnd) &&
    monthsTouched(line.servicePeriodStart!, line.servicePeriodEnd!) > 1;
}

/**
 * The journal an approved bill posts.
 *
 * For goods received against an order, receipt already credited GRNI at the
 * *ordered* price. The bill clears that exact amount and credits payables at
 * the *billed* price; the difference is purchase price variance.
 *
 *   Dr GRNI            qty × ordered cost      (clears the receipt)
 *   Dr/Cr COGS         the difference          (price variance)
 *   Dr Tax payable     input tax               (reduces what is owed to the tax authority)
 *   Cr Payables        bill total
 *
 * Lines with no order (a utility bill) have no receipt behind them, so they
 * debit the account their category maps to (operating expense when
 * uncategorised), or prepaid expenses when they cover more than a month.
 *
 * Price variance goes to cost of sales rather than back into inventory
 * value. That is a simplification: strictly, the portion still on the shelf
 * should revalue stock. It keeps a bill from reaching back into a moving
 * average that later receipts and issues have already moved on from.
 *
 * Two VAT treatments change the tax lines:
 *
 * - **Blocked** input tax (entertainment, private-use cars) cannot be
 *   reclaimed, so it is part of the cost: it debits the largest expense the
 *   bill carries (cost of sales when the bill is all goods), not tax payable.
 * - **Reverse charge and imports.** The supplier charged nothing; the buyer
 *   self-assesses. Output and input tax are both booked on tax payable, so
 *   they cancel in the ledger and the VAT return shows both sides.
 *
 *   Dr Tax payable     self-assessed input tax
 *   Cr Tax payable     self-assessed output tax
 */
export function billPostingLines(
  lines: BillLineForPosting[],
  taxAmount: number,
  reference: { billNumber: string; supplierName: string },
  vat: { blocked?: boolean; selfAssessed?: number; reverseCharge?: boolean } = {},
): JournalLineInput[] {
  const supplierVatError = selfAssessedBillTaxError(taxAmount, {
    isReverseCharge: Boolean(vat.reverseCharge) || (vat.selfAssessed ?? 0) > 0,
  });
  if (supplierVatError) throw new Error(supplierVatError);
  let grni = 0;
  let variance = 0;
  const expenseByRole = new Map<LedgerRole, number>();
  const expenseName = new Map<LedgerRole, string>();

  for (const line of lines) {
    const billed = money(line.qty * line.unitCost);
    if (line.orderUnitCost != null) {
      const cleared = money(line.qty * line.orderUnitCost);
      grni = money(grni + cleared);
      variance = money(variance + (billed - cleared));
    } else if (line.landedCost) {
      const role = LEDGER_ROLES.INVENTORY;
      if (!expenseName.has(role)) expenseName.set(role, 'Landed cost');
      expenseByRole.set(role, money((expenseByRole.get(role) ?? 0) + billed));
    } else {
      const role = isSpread(line) ? LEDGER_ROLES.PREPAID_EXPENSES : expenseCategoryRole(line.category);
      if (!expenseName.has(role)) {
        expenseName.set(
          role,
          role === LEDGER_ROLES.PREPAID_EXPENSES
            ? 'Prepaid expenses'
            : line.category?.trim() ? normaliseExpenseCategory(line.category) : 'Operating expense',
        );
      }
      expenseByRole.set(role, money((expenseByRole.get(role) ?? 0) + billed));
    }
  }

  const expense = money([...expenseByRole.values()].reduce((s, v) => s + v, 0));
  const tax = money(Math.max(0, taxAmount));
  const payable = money(grni + variance + expense + tax);
  const label = `Bill ${reference.billNumber} from ${reference.supplierName}`;
  const out: JournalLineInput[] = [];

  if (grni !== 0) {
    out.push({ role: LEDGER_ROLES.GRNI, accountName: 'Goods received not invoiced', debit: grni, credit: 0, description: label });
  }
  if (variance > 0) {
    out.push({ role: LEDGER_ROLES.COGS, accountName: 'Purchase price variance', debit: variance, credit: 0, description: label });
  } else if (variance < 0) {
    out.push({ role: LEDGER_ROLES.COGS, accountName: 'Purchase price variance', debit: 0, credit: -variance, description: label });
  }
  for (const [role, amount] of expenseByRole) {
    if (amount === 0) continue;
    out.push({
      role,
      accountName: expenseName.get(role) ?? 'Operating expense',
      debit: amount,
      credit: 0,
      description: label,
    });
  }
  if (tax !== 0 && vat.blocked) {
    // Never prepaid: nothing would ever release it to expense.
    // Nor inventory: the stock is revalued by exactly the landed cost, and a
    // debit beside it would leave the account and the shelf apart.
    let costRole: LedgerRole =
      grni !== 0 || expenseByRole.has(LEDGER_ROLES.INVENTORY) ? LEDGER_ROLES.COGS : LEDGER_ROLES.OPERATING_EXPENSE;
    let largest = 0;
    for (const [role, amount] of expenseByRole) {
      if (role !== LEDGER_ROLES.PREPAID_EXPENSES && role !== LEDGER_ROLES.INVENTORY && amount > largest) {
        largest = amount;
        costRole = role;
      }
    }
    out.push({ role: costRole, accountName: 'Non-recoverable VAT', debit: tax, credit: 0, description: label });
  } else if (tax !== 0) {
    out.push({ role: LEDGER_ROLES.TAX_PAYABLE, accountName: 'Input tax', debit: tax, credit: 0, description: label });
  }
  const selfAssessed = money(Math.max(0, vat.selfAssessed ?? 0));
  if (selfAssessed !== 0) {
    out.push(
      { role: LEDGER_ROLES.TAX_PAYABLE, accountName: 'Input tax (reverse charge)', debit: selfAssessed, credit: 0, description: label },
      { role: LEDGER_ROLES.TAX_PAYABLE, accountName: 'Output tax (reverse charge)', debit: 0, credit: selfAssessed, description: label },
    );
  }
  if (payable !== 0) {
    out.push({ role: LEDGER_ROLES.ACCOUNTS_PAYABLE, accountName: 'Accounts payable', debit: 0, credit: payable, description: label });
  }
  return out;
}

/**
 * Why a bill cannot carry the VAT typed on it, or null when it can.
 *
 * On a reverse-charge or import code the supplier charged no VAT: the buyer
 * self-assesses it, and the posting already books that as input tax. A
 * typed tax amount on top would be reclaimed a second time, VAT nobody paid.
 */
export function selfAssessedBillTaxError(
  taxAmount: number | null | undefined,
  code: { isReverseCharge: boolean; code?: string | null } | null | undefined,
): string | null {
  if (!code?.isReverseCharge || !(Number(taxAmount) > 0)) return null;
  return `${code.code ? `${code.code} is` : 'This is'} a reverse-charge or import tax code: the supplier charged no VAT and it is self-assessed, so the bill's tax amount must be 0`;
}

export function billTotals(
  lines: { qty: number; unitCost: number }[],
  taxAmount: number,
): { subtotal: number; tax: number; total: number } {
  const subtotal = money(lines.reduce((sum, l) => sum + money(l.qty * l.unitCost), 0));
  const tax = money(Math.max(0, taxAmount));
  return { subtotal, tax, total: money(subtotal + tax) };
}

/* ------------------------------------------------------------------ *
 * Aging
 * ------------------------------------------------------------------ */

export type AgingBucket = 'CURRENT' | 'DAYS_1_30' | 'DAYS_31_60' | 'DAYS_61_90' | 'DAYS_OVER_90';

export const AGING_BUCKETS: AgingBucket[] = [
  'CURRENT',
  'DAYS_1_30',
  'DAYS_31_60',
  'DAYS_61_90',
  'DAYS_OVER_90',
];

/** Whole days past due, by calendar date in UTC — a bill due today is current. */
/**
 * Whole UAE days from the due day to `asOf`. A report asked about a calendar
 * day passes that day as `YYYY-MM-DD`, so it is read as that day, not as the
 * UAE day its end-of-day instant falls in.
 */
export function daysOverdue(dueDate: Date | string, asOf: Date | string = new Date()): number {
  const day = (v: Date | string) => Date.parse(`${documentDay(v)}T00:00:00Z`);
  return Math.floor((day(asOf) - day(dueDate)) / 86_400_000);
}

export function agingBucket(dueDate: Date | string | null, asOf: Date | string = new Date()): AgingBucket {
  if (!dueDate) return 'CURRENT';
  const days = daysOverdue(dueDate, asOf);
  if (days <= 0) return 'CURRENT';
  if (days <= 30) return 'DAYS_1_30';
  if (days <= 60) return 'DAYS_31_60';
  if (days <= 90) return 'DAYS_61_90';
  return 'DAYS_OVER_90';
}

/** Which statuses each status may move to. Payment moves are driven by the amounts, not called directly. */
export const BILL_TRANSITIONS: Record<BillStatus, BillStatus[]> = {
  DRAFT: ['APPROVED', 'DISPUTED', 'CANCELLED'],
  DISPUTED: ['DRAFT', 'CANCELLED'],
  APPROVED: ['PARTIALLY_PAID', 'PAID'],
  PARTIALLY_PAID: ['PAID', 'APPROVED'],
  PAID: ['PARTIALLY_PAID'],
  CANCELLED: [],
};

export function canTransitionBill(from: BillStatus, to: BillStatus): boolean {
  return BILL_TRANSITIONS[from]?.includes(to) ?? false;
}

/* ------------------------------------------------------------------ *
 * Wire shapes
 * ------------------------------------------------------------------ */

export interface SupplierBillLineDto {
  id: string;
  purchaseOrderLineId: string | null;
  /** Set on a duty, freight or clearing line carried into another order's stock. */
  landedCostPurchaseOrderId?: string | null;
  description: string;
  qty: number;
  unitCost: number;
  orderUnitCost: number | null;
  lineTotal: number;
  category?: string | null;
  servicePeriodStart?: string | null;
  servicePeriodEnd?: string | null;
}

export interface SupplierBillDto {
  id: string;
  billNumber: string;
  supplierInvoiceNumber: string;
  supplierId: string;
  supplierName: string;
  purchaseOrderId: string | null;
  /** The customer order this bill counts against: its own, or its purchase order's. */
  salesOrderId?: string | null;
  status: BillStatus;
  matchStatus: BillMatchStatus;
  currency: string;
  billDate: string;
  dueDate: string | null;
  subtotalAmount: number;
  taxAmount: number;
  totalAmount: number;
  paidAmount: number;
  notes: string | null;
  varianceApproved: boolean;
  disputeReason: string | null;
  lines: SupplierBillLineDto[];
  createdAt: string;
}

export interface BillPaymentDto {
  id: string;
  financeAccountId: string;
  amount: number;
  paidAt: string;
  reference: string | null;
  reversedAt: string | null;
}

export interface BillableOrderLineDto {
  purchaseOrderLineId: string;
  materialId: string | null;
  description: string;
  qtyOrdered: number;
  qtyReceived: number;
  qtyBilled: number;
  qtyBillable: number;
  orderUnitCost: number;
}

export interface AgingReportDto {
  asOf: string;
  buckets: Record<AgingBucket, number>;
  /** Outstanding supplier bills, in base currency. */
  total: number;
  /** The payables account balance at `asOf`. */
  ledgerBalance: number;
  /** `total + staffClaimsTotal - ledgerBalance`. Zero unless the account holds something neither explains. */
  difference: number;
  /**
   * Approved expense claims not yet reimbursed. They are owed to staff, not
   * suppliers, but sit in the same payables account, so the reconciliation
   * has to count them.
   */
  staffClaimsTotal?: number;
  staffClaims?: {
    id: string;
    claimNumber: string;
    employeeName: string;
    /** In base currency, as posted. */
    outstanding: number;
  }[];
  bills: {
    id: string;
    billNumber: string;
    supplierName: string;
    dueDate: string | null;
    /** In the bill's own currency. */
    outstanding: number;
    currency?: string;
    /** At the rate the bill was booked at; buckets and total are sums of this. */
    outstandingBase?: number;
    bucket: AgingBucket;
  }[];
}
