import type { QuoteLineCostSnapshot } from '../quotes/types';
import { costLineOperations, hasLineOperations, splitBudget, type LineOperations, type OperationsCost } from './operations';
import { ceilToStep } from './engine';
import { costTrade, type TradeCost, type TradeInput } from './trade';
import { isWholeUnit, type CostingCatalog, type DielineCostNote, type MaterialUom } from './types';

/**
 * Quick costing: what a hand-typed, one-off line costs, without building a
 * product template.
 *
 * The estimator says what the job uses, for the whole line: materials from
 * stock, hours on each machine or work centre, anything bought in, and an
 * overhead %. Materials and hours are costed at the catalog's own rates on
 * the server; only a bought-in amount is a figure a person types.
 */
export interface QuickCostMaterialInput {
  materialId: string;
  /** In the material's own unit (sheets, metres, kg, pieces), for the whole line. */
  quantity: number;
}

/**
 * Whether an hours or bought-in amount is for each piece on the line (it grows
 * with the quantity) or once for the whole job (setup, a delivery, an
 * installer's day).
 */
export type QuickCostPer = 'piece' | 'job';

/** Hours rows are per piece unless said otherwise; bought-in rows are for the whole job. */
export const QUICK_COST_DEFAULT_PER = { hours: 'piece', boughtIn: 'job' } as const;

export interface QuickCostHoursInput {
  workCenterId: string;
  /** Hours on this machine or work centre: for each piece, or once for the whole job. */
  hours: number;
  per?: QuickCostPer;
}

export interface QuickCostBoughtInInput {
  description: string;
  /** What the shop pays for it: for each piece, or once for the whole job. Typed by a person. */
  amount: number;
  per?: QuickCostPer;
}

export interface QuickCostInput {
  materials: QuickCostMaterialInput[];
  hours: QuickCostHoursInput[];
  boughtIn: QuickCostBoughtInInput[];
  /** A die line whose material is measured and added to what is entered here. */
  dielineId?: string | null;
  /** Goods bought and resold: the supplier's price and what it takes to land them. */
  trade?: TradeInput | null;
  /** A budget that replaces the hours above, and operations typed with their cost. */
  operations?: LineOperations | null;
  /** Burden on the direct cost, 0-1. */
  overheadPct: number;
  /**
   * The line quantity the material amounts were entered for. Materials are
   * for the whole line and scale when its quantity changes; per-piece hours
   * and bought-in follow the quantity directly, whole-job ones never change.
   */
  costedForQuantity: number;
}

export interface QuickCostMaterialLine {
  materialId: string;
  name: string;
  uom: MaterialUom;
  quantity: number;
  wastePct: number;
  /** Quantity plus the material's waste, whole sheets and pieces rounded up. */
  purchaseUnits: number;
  unitCost: number;
  cost: number;
}

export interface QuickCostHoursLine {
  workCenterId: string;
  name: string;
  per: QuickCostPer;
  /** As entered: for each piece, or for the whole job. */
  hoursEach: number;
  /** For the whole line. */
  hours: number;
  /** After the work centre's minimum charge. */
  chargedHours: number;
  ratePerHour: number;
  machineCost: number;
  laborCost: number;
  cost: number;
}

export interface QuickCostBoughtInLine {
  description: string;
  per: QuickCostPer;
  /** As entered: for each piece, or for the whole job. */
  amountEach: number;
  /** For the whole line. */
  amount: number;
}

/** What a die line takes for the whole line, ready to be added to a quick costing. */
export interface QuickCostDieline {
  lines: QuickCostMaterialLine[];
  note: DielineCostNote;
}

export interface QuickCostBreakdown {
  materials: QuickCostMaterialLine[];
  /** The part of the material measured from a die line. */
  dieline?: QuickCostDieline;
  hours: QuickCostHoursLine[];
  boughtIn: QuickCostBoughtInLine[];
  trade?: TradeCost;
  operationsCost: OperationsCost;
  materialCost: number;
  machineCost: number;
  laborCost: number;
  boughtInCost: number;
  directCost: number;
  overheadPct: number;
  overheadCost: number;
  totalCost: number;
  /** `totalCost` over the line quantity. */
  unitCost: number;
  quantity: number;
  /** Line quantity over `costedForQuantity`, applied to materials: 1 unless the quantity changed since. */
  scale: number;
}

export class QuickCostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuickCostError';
  }
}

const money = (value: number): number => Math.round(value * 100) / 100;
const cost4 = (value: number): number => Math.round(value * 10000) / 10000;

/** True when the costing names anything at all; an empty one has no cost to give. */
export function hasQuickCostInputs(input: QuickCostInput | null | undefined): input is QuickCostInput {
  return Boolean(
    input && (input.materials?.length || input.hours?.length || input.boughtIn?.length || input.dielineId || input.trade || hasLineOperations(input.operations)),
  );
}

/**
 * True when the shop makes nothing on the line, only buys and resells it: the
 * margin on traded goods is then the one to aim for.
 */
export function isTradedCosting(input: QuickCostInput): boolean {
  if (input.materials?.length || input.hours?.length || input.dielineId) return false;
  return Boolean(input.trade || input.boughtIn?.length);
}

/**
 * Costs a quick costing against the shop's own rates.
 *
 * Throws `QuickCostError` with a message for a person when a material or work
 * centre no longer exists, or when the costing adds up to nothing: a cost of
 * zero would read as a 100% margin and clear any floor.
 */
export function costQuickLine(
  input: QuickCostInput,
  catalog: Pick<CostingCatalog, 'materials' | 'workCenters'>,
  lineQuantity: number,
  dieline?: QuickCostDieline,
  /** What one unit of the supplier's currency is worth in the books'; null when there is no rate. */
  supplierRate: number | null = 1,
): QuickCostBreakdown {
  if (input.dielineId && !dieline?.note.used) {
    // Costing the rest without the box would give a cost that is too low.
    throw new QuickCostError(dieline?.note.problem ?? 'The die line this costing uses has been deleted');
  }
  if (input.trade && !supplierRate) {
    throw new QuickCostError(`There is no exchange rate for ${input.trade.currency}. Add it under Finance → Currencies.`);
  }
  const quantity = lineQuantity > 0 ? lineQuantity : 1;
  const costedFor = Number(input.costedForQuantity) > 0 ? Number(input.costedForQuantity) : quantity;
  const scale = quantity / costedFor;

  const materials = (input.materials ?? []).map((row): QuickCostMaterialLine => {
    const material = catalog.materials[row.materialId];
    if (!material) throw new QuickCostError('A material in this costing has been removed from the catalog');
    const wastePct = material.wastePct ?? 0;
    const withWaste = row.quantity * scale * (1 + wastePct);
    // Rounded to 6dp first, so 2 × 1.05 does not become 3 sheets on a float.
    const purchaseUnits = isWholeUnit(material.uom) ? Math.ceil(Math.round(withWaste * 1e6) / 1e6) : withWaste;
    return {
      materialId: material.id,
      name: material.name,
      uom: material.uom,
      quantity: row.quantity * scale,
      wastePct,
      purchaseUnits: Math.round(purchaseUnits * 1000) / 1000,
      unitCost: material.costPerUom,
      cost: cost4(purchaseUnits * material.costPerUom),
    };
  });

  const hours = (input.hours ?? []).map((row): QuickCostHoursLine => {
    const centre = catalog.workCenters[row.workCenterId];
    if (!centre) throw new QuickCostError('A machine or work centre in this costing has been removed');
    const per = row.per ?? QUICK_COST_DEFAULT_PER.hours;
    const lineHours = per === 'piece' ? row.hours * quantity : row.hours;
    const minHours = (centre.minChargeMinutes ?? 0) / 60;
    const chargedHours = Math.max(lineHours, minHours);
    const machineCost = cost4(chargedHours * centre.machineCostPerHour);
    const laborCost = cost4(chargedHours * centre.laborCostPerHour);
    return {
      workCenterId: centre.id,
      name: centre.name,
      per,
      hoursEach: row.hours,
      hours: Math.round(lineHours * 1000) / 1000,
      chargedHours: Math.round(chargedHours * 1000) / 1000,
      ratePerHour: centre.machineCostPerHour + centre.laborCostPerHour,
      machineCost,
      laborCost,
      cost: cost4(machineCost + laborCost),
    };
  });

  const boughtIn = (input.boughtIn ?? []).map((row): QuickCostBoughtInLine => {
    const per = row.per ?? QUICK_COST_DEFAULT_PER.boughtIn;
    return {
      description: row.description,
      per,
      amountEach: row.amount,
      amount: money(per === 'piece' ? row.amount * quantity : row.amount),
    };
  });

  const measured = input.dielineId ? dieline : undefined;
  const materialCost = [...materials, ...(measured?.lines ?? [])].reduce((sum, line) => sum + line.cost, 0);
  const hoursMachine = hours.reduce((sum, line) => sum + line.machineCost, 0);
  const hoursLabor = hours.reduce((sum, line) => sum + line.laborCost, 0);
  const operationsCost = costLineOperations(hoursMachine + hoursLabor, input.operations, quantity);
  const counted =
    operationsCost.budget === null
      ? { machine: hoursMachine, labor: hoursLabor }
      : splitBudget(operationsCost.budget, hoursMachine, hoursLabor);
  const machineCost = counted.machine;
  const laborCost = counted.labor + operationsCost.addedTotal;
  const trade = input.trade ? costTrade(input.trade, quantity, supplierRate!) : undefined;
  const boughtInCost = boughtIn.reduce((sum, line) => sum + line.amount, 0) + (trade?.total ?? 0);
  const directCost = materialCost + machineCost + laborCost + boughtInCost;
  if (!(directCost > 0)) {
    throw new QuickCostError('This costing adds up to nothing. Add a material, some hours or a bought-in item.');
  }
  const overheadPct = Math.min(1, Math.max(0, Number(input.overheadPct) || 0));
  const overheadCost = directCost * overheadPct;
  const totalCost = money(directCost + overheadCost);

  return {
    materials,
    ...(measured ? { dieline: measured } : {}),
    hours,
    boughtIn,
    ...(trade ? { trade } : {}),
    operationsCost,
    materialCost: money(materialCost),
    machineCost: money(machineCost),
    laborCost: money(laborCost),
    boughtInCost: money(boughtInCost),
    directCost: money(directCost),
    overheadPct,
    overheadCost: money(overheadCost),
    totalCost,
    unitCost: cost4(totalCost / quantity),
    quantity,
    scale,
  };
}

/**
 * The lowest unit price that keeps `targetMarginPct` of the line's untaxed
 * subtotal after its discount, rounded up to the cent, or finer for a piece
 * that costs a few cents: a tag at 0.045 is not 0.05. Null when the target
 * cannot be reached (100% or more) or the discount takes everything.
 */
export function priceForMargin(
  unitCost: number,
  targetMarginPct: number,
  discountPct = 0,
): number | null {
  const keep = 1 - targetMarginPct;
  const afterDiscount = 1 - Math.min(100, Math.max(0, discountPct)) / 100;
  if (!(keep > 0) || !(afterDiscount > 0)) return null;
  const price = unitCost / keep / afterDiscount;
  return ceilToStep(price, unitPriceStep(price));
}

/** Prices are quoted to the cent; only a piece that sells for a few cents needs finer. */
export function unitPriceStep(price: number): number {
  return price < 0.5 ? 0.0001 : 0.01;
}

/** The cost a quick costing puts on its quote line. */
export function quickCostSnapshot(breakdown: QuickCostBreakdown): QuoteLineCostSnapshot {
  return {
    unitCost: breakdown.unitCost,
    totalCost: breakdown.totalCost,
    source: 'QUICK',
    materialCost: breakdown.materialCost,
    machineCost: breakdown.machineCost,
    laborCost: breakdown.laborCost,
    boughtInCost: breakdown.boughtInCost,
    overheadCost: breakdown.overheadCost,
    ...(breakdown.dieline ? { dieline: breakdown.dieline.note } : {}),
  };
}
