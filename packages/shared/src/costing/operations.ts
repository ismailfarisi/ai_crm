import type { OperationCostLine } from './types';

/**
 * What an estimator types about the work on one line, in base currency.
 *
 * A budget replaces the machine and labour cost the template (or the hours on
 * a quick costing) works out. An added operation is one the template does not
 * have, UV printing say, and always comes on top of whichever of the two is
 * counted. Material, tooling, overhead and margin follow as they did.
 */
export interface LineOperations {
  budget?: OperationsBudget | null;
  added?: AddedOperation[];
}

/** Each piece follows the quantity; the whole job is one amount whatever the quantity. */
export type OperationsPer = 'piece' | 'job';

export interface OperationsBudget {
  amount: number;
  per: OperationsPer;
}

export interface AddedOperation {
  name: string;
  amount: number;
  per: OperationsPer;
  /** The entry in the shop's own list of work centres, when it is on it. */
  workCenterId?: string | null;
}

export interface OperationsCost {
  /** Machine and labour as the template or the hours work them out, for the whole line. */
  calculated: number;
  /** The typed budget for the whole line; null when the calculated cost is used. */
  budget: number | null;
  added: (AddedOperation & { total: number })[];
  addedTotal: number;
  /** What the line is charged for operations: budget or calculated, plus the added ones. */
  total: number;
}

const cost4 = (value: number): number => Math.round(value * 10000) / 10000;

const forLine = (row: { amount: number; per: OperationsPer }, quantity: number): number =>
  cost4(row.per === 'piece' ? row.amount * quantity : row.amount);

export const hasLineOperations = (input: LineOperations | null | undefined): input is LineOperations =>
  Boolean(input && (input.budget || input.added?.length));

/** What the operations of one line cost, and what each part of that is. */
export function costLineOperations(
  calculated: number,
  input: LineOperations | null | undefined,
  quantity: number,
): OperationsCost {
  const budget = input?.budget ? forLine(input.budget, quantity) : null;
  const added = (input?.added ?? []).map((row) => ({ ...row, total: forLine(row, quantity) }));
  const addedTotal = cost4(added.reduce((sum, row) => sum + row.total, 0));
  return { calculated: cost4(calculated), budget, added, addedTotal, total: cost4((budget ?? calculated) + addedTotal) };
}

/**
 * Machine and labour once a budget is in: the budget, split the way the
 * calculated cost was, or all labour when there was nothing to split.
 */
export function splitBudget(
  budget: number,
  machine: number,
  labor: number,
): { machine: number; labor: number } {
  const calculated = machine + labor;
  const share = calculated > 0 ? cost4((budget * machine) / calculated) : 0;
  return { machine: share, labor: cost4(budget - share) };
}

const PACKING = /\b(pack|packing|inspect|qc)\b/i;

/**
 * The added operations as steps on the job, before the packing if that is how
 * the routing ends. Nobody has said how long they take, so they carry no
 * minutes; their cost is in the line's labour.
 */
export function withAddedOperations(lines: OperationCostLine[], cost: OperationsCost): OperationCostLine[] {
  if (!cost.added.length) return lines;
  const steps = cost.added.map((row, index): OperationCostLine => ({
    key: `added_${index + 1}`,
    label: row.name,
    workCenterId: row.workCenterId ?? null,
    workCenterName: row.name,
    sequence: 0,
    branch: null,
    setupMinutes: 0,
    runMinutes: 0,
    chargedMinutes: 0,
    machineCost: 0,
    laborCost: row.total,
    cost: row.total,
    added: true,
  }));
  const last = lines[lines.length - 1];
  const at = last && (PACKING.test(last.label) || /pack/i.test(last.key)) ? lines.length - 1 : lines.length;
  return [...lines.slice(0, at), ...steps, ...lines.slice(at)].map((line, index) => ({ ...line, sequence: (index + 1) * 10 }));
}
