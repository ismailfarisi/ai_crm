import type { LineOperations, OperationsPer } from '@saas/shared';

export interface AddedRow {
  key: string;
  name: string;
  amount: string;
  per: OperationsPer;
  workCenterId: string | null;
}

/** The operations fields as they are typed. */
export interface OperationsForm {
  useBudget: boolean;
  budget: string;
  budgetPer: OperationsPer;
  added: AddedRow[];
}

let nextKey = 0;
export const blankOperation = (): AddedRow => ({ key: `op${++nextKey}`, name: '', amount: '', per: 'piece', workCenterId: null });

export function operationsForm(saved: LineOperations | null | undefined): OperationsForm {
  return {
    useBudget: Boolean(saved?.budget),
    budget: saved?.budget ? String(saved.budget.amount) : '',
    budgetPer: saved?.budget?.per ?? 'piece',
    added: (saved?.added ?? []).map((row) => ({
      ...blankOperation(),
      name: row.name,
      amount: String(row.amount),
      per: row.per,
      workCenterId: row.workCenterId ?? null,
    })),
  };
}

const amountOf = (text: string): number => {
  const value = Number(text);
  return Number.isFinite(value) && value > 0 ? value : 0;
};

/** Something typed that is not yet a cost, so the figure on screen leaves it out. */
export const isHalfTyped = (form: OperationsForm): boolean =>
  (form.useBudget && !amountOf(form.budget)) ||
  form.added.some((row) => Boolean(row.name.trim() || row.amount.trim()) && !(row.name.trim() && amountOf(row.amount)));

/** What is complete enough to cost; undefined when there is nothing. */
export function lineOperations(form: OperationsForm): LineOperations | undefined {
  const added = form.added
    .filter((row) => row.name.trim() && amountOf(row.amount))
    .map((row) => ({
      name: row.name.trim(),
      amount: amountOf(row.amount),
      per: row.per,
      ...(row.workCenterId ? { workCenterId: row.workCenterId } : {}),
    }));
  const budget = form.useBudget && amountOf(form.budget) ? { amount: amountOf(form.budget), per: form.budgetPer } : null;
  if (!budget && !added.length) return undefined;
  return { ...(budget ? { budget } : {}), ...(added.length ? { added } : {}) };
}

/** One line for the quote editor: "Operations budget 8 each piece. Added: UV printing." */
export function describeOperations(saved: LineOperations | null | undefined, money: (n: number) => string): string | null {
  const parts = [
    saved?.budget ? `Operations budget ${money(saved.budget.amount)} ${saved.budget.per === 'piece' ? 'each' : 'for the job'}` : '',
    saved?.added?.length ? `Added: ${saved.added.map((row) => row.name).join(', ')}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join('. ') : null;
}
