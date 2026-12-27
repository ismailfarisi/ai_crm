import { costTemplate, findStarterTemplate } from '@saas/shared';

/**
 * The page's one sample job, priced by the engine with the rigid-box starter
 * every new workspace can install. Server only: importing `@saas/shared` into
 * a client component would ship the whole package to every visitor, so client
 * scenes take these figures as props.
 */
const STARTER = findStarterTemplate('rigid-box')!;
const BOX = { length_mm: 200, width_mm: 150, height_mm: 60, foil: true };
const VAT_RATE = 0.05;

export interface SampleRun {
  quantity: number;
  sheets: number;
  basePerSheet: number;
  lidPerSheet: number;
  /** Cost per box by heading; they add up to `unitCost`. */
  lines: [label: string, value: number][];
  unitCost: number;
  unitPrice: number;
  marginPct: number;
}

const cents = (n: number) => Math.round((n + 1e-9) * 100) / 100;

function price(quantity: number): SampleRun & { wrapSheets: number; total: number } {
  const job = costTemplate(STARTER.template, STARTER.catalog, BOX, quantity);
  const material = (key: string) => job.materials.find((m) => m.key === key)!;
  const base = material('board_base');
  const lid = material('board_lid');
  const board = base.cost + lid.cost;

  const lines: [string, number][] = [
    ['Board', board],
    ['Wrap, foil & glue', job.materialCost - board],
    ['Machine time', job.machineCost],
    ['Labour', job.laborCost],
    ['Dies & blocks', job.amortizedToolingCost],
    ['Overhead', job.overheadCost],
  ].map(([label, total]) => [label as string, cents((total as number) / quantity)]);
  const unitCost = cents(job.unitCost);
  // Rounding each heading can leave a fils over; the largest line takes it.
  lines[0][1] = cents(lines[0][1] + unitCost - lines.reduce((sum, [, v]) => sum + v, 0));

  return {
    quantity,
    sheets: base.purchaseUnits + lid.purchaseUnits,
    basePerSheet: base.perSheet!,
    lidPerSheet: lid.perSheet!,
    wrapSheets: material('wrap_base').purchaseUnits + material('wrap_lid').purchaseUnits,
    lines,
    unitCost,
    unitPrice: job.price.unitPrice,
    marginPct: Math.round(job.price.marginPct * 100),
    total: job.price.totalPrice,
  };
}

export const money = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const whole = (n: number) => n.toLocaleString('en-US');

const small = price(1000);
const main = price(5000);
const vat = cents(main.total * VAT_RATE);

export const sampleRuns: SampleRun[] = [small, main].map(
  ({ quantity, sheets, basePerSheet, lidPerSheet, lines, unitCost, unitPrice, marginPct }) => ({
    quantity, sheets, basePerSheet, lidPerSheet, lines, unitCost, unitPrice, marginPct,
  }),
);
export const sampleJob = { ...main, vat, gross: main.total + vat };
