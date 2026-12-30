import type { ExprValue } from './expression';
import type { GrainDirection } from './nesting';
import type { OperationsCost } from './operations';

/* ------------------------------------------------------------------ *
 * Cost primitives — tenant-configurable data, no code
 * ------------------------------------------------------------------ */

/**
 * `M2` and `M3` are area and volume cut from something bigger (leather, foam),
 * so a job is charged for the part it uses. `AMOUNT` is money paid to somebody
 * else, one unit per unit of currency: it costs a line and is never stock.
 */
export type MaterialUom = 'SHEET' | 'METRE' | 'M2' | 'M3' | 'KG' | 'EACH' | 'AMOUNT';

/** Sold and drawn from stock whole; everything else can be used in part. */
export const isWholeUnit = (uom: string): boolean => uom === 'SHEET' || uom === 'EACH';

export const MATERIAL_UOM_WORDS: Record<MaterialUom, { one: string; many: string }> = {
  SHEET: { one: 'sheet', many: 'sheets' },
  METRE: { one: 'metre', many: 'metres' },
  M2: { one: 'm²', many: 'm²' },
  M3: { one: 'm³', many: 'm³' },
  KG: { one: 'kg', many: 'kg' },
  EACH: { one: 'piece', many: 'pieces' },
  AMOUNT: { one: 'in money', many: 'in money' },
};

/** "sheets", "m²"; a unit this list doesn't know is shown as it is. */
export function uomWord(uom: string | null | undefined, quantity = 2): string {
  const words = MATERIAL_UOM_WORDS[(uom ?? '').toUpperCase() as MaterialUom];
  return words ? (quantity === 1 ? words.one : words.many) : (uom ?? '').toLowerCase();
}

export interface Material {
  id: string;
  sku?: string;
  name: string;
  uom: MaterialUom;
  /** Purchase cost of one `uom`. Kept at 4dp — unit costs divide. */
  costPerUom: number;
  /** Required when `uom === 'SHEET'`. */
  sheetWidthMm?: number;
  sheetHeightMm?: number;
  /** A grained or pre-printed stock cannot be rotated when nesting. */
  grain?: GrainDirection;
  /** Default scrap allowance, 0-1. A template line may override it. */
  wastePct?: number;
  /** When a person last confirmed the price with a supplier; empty while it is an estimate. */
  costConfirmedAt?: string | null;
}

export interface WorkCenter {
  id: string;
  name: string;
  /** Make-ready. Charged once per operation, regardless of order quantity. */
  setupMinutes: number;
  machineCostPerHour: number;
  laborCostPerHour: number;
  laborRoleId?: string | null;
  /** Rework/spoilage as a time uplift on run minutes, 0-1. */
  scrapPct?: number;
  /** Nobody books the press for four minutes. */
  minChargeMinutes?: number;
  /** Drives lead time, not cost. */
  dailyCapacityMinutes?: number;
}

export interface Tooling {
  id: string;
  name: string;
  cost: number;
  /**
   * `true` folds the cost into the unit price; `false` bills it as its own
   * line. Either way, a reusable die must not be charged twice on a repeat
   * order — that is the caller's job, via `ToolingContext.alreadyOwned`.
   */
  amortize: boolean;
  reusable: boolean;
}

export interface CostingCatalog {
  materials: Record<string, Material>;
  workCenters: Record<string, WorkCenter>;
  tooling: Record<string, Tooling>;
}

/* ------------------------------------------------------------------ *
 * Product template — parameters + BOM + routing
 * ------------------------------------------------------------------ */

export type ParameterType = 'NUMBER' | 'ENUM' | 'BOOLEAN';

export interface TemplateParameter {
  key: string;
  label: string;
  type: ParameterType;
  unit?: string;
  defaultValue?: ExprValue;
  min?: number;
  max?: number;
  options?: string[];
  help?: string;
  /**
   * Shop-side only (how it is sourced, what the factory charges): used for
   * costing, never printed in the customer's line description.
   */
  internal?: boolean;
}

/** A named intermediate, evaluated in declaration order. */
export interface DerivedVariable {
  key: string;
  label?: string;
  formula: string;
  unit?: string;
}

/**
 * - `SHEET_NEST` — nest a blank onto a purchased sheet. Stepped.
 * - `PER_UNIT`   — formula gives consumption per finished piece.
 * - `FIXED`      — formula gives total consumption for the whole order.
 */
export type MaterialConsumption = 'SHEET_NEST' | 'PER_UNIT' | 'FIXED';

export interface TemplateMaterial {
  /** Identifier published into scope as `<key>_units`, `<key>_cost`, … */
  key: string;
  label: string;
  materialId: string;
  mode: MaterialConsumption;
  /** `SHEET_NEST` only. */
  blankWidthFormula?: string;
  blankHeightFormula?: string;
  marginMm?: number;
  gutterMm?: number;
  /** `PER_UNIT` / `FIXED` only — result is in the material's own UoM. */
  quantityFormula?: string;
  /** Overrides `Material.wastePct`. */
  wastePctFormula?: string;
  /** Skip this line entirely when the expression is false. */
  condition?: string;
}

export interface TemplateOperation {
  /** Published into scope as `<key>_minutes`, `<key>_cost`. */
  key: string;
  label: string;
  workCenterId: string;
  sequence: number;
  /** Defaults to the work centre's own setup time. */
  setupMinutesFormula?: string;
  /** May reference material results, e.g. `board_base_units / 900 * 60`. */
  runMinutesFormula: string;
  condition?: string;
  /**
   * Concurrent branch name. Operations on the same branch run in sequence;
   * different branches run at the same time. Ungrouped operations are serial.
   * Printing and laminating the wrap is one branch, die-cutting the board is
   * another — they happen side by side, then both feed hand-wrapping.
   */
  branch?: string | null;
}

export interface TemplateTooling {
  key: string;
  label: string;
  toolingId: string;
  condition?: string;
}

export interface TemplatePricing {
  /**
   * `MARGIN` divides by `(1 - rate)`; `MARKUP` multiplies by `(1 + rate)`.
   * These are not the same number — 30% markup is 23% margin — so the method
   * is stored explicitly rather than inferred.
   */
  method: 'MARGIN' | 'MARKUP';
  rate: number;
  /**
   * Burden on direct cost, 0-1. `null` (or absent) means "use the shop-wide
   * rate" from the costing policy (`CostingPolicy.defaultOverheadPct`).
   */
  overheadPct?: number | null;
  /** Floor on the order total, before separately-billed tooling. */
  minCharge?: number;
  /** Round the unit price up to this increment, e.g. 0.05. */
  roundUnitPriceTo?: number;
}

/** A flat-blank drawing the quote configurator knows how to draw. */
export type BlankPreviewKind = 'RIGID_BOX';

export interface ProductTemplate {
  id: string;
  tenantId?: string;
  /** Immutable. A quote references a version, never the live template. */
  version: number;
  name: string;
  description?: string;
  currency?: string;
  /**
   * Which flat blank the quote configurator draws. Only box templates set
   * it: a sign or cabinet also has length/width/height but no box net.
   */
  blankPreview?: BlankPreviewKind | null;
  parameters: TemplateParameter[];
  derived?: DerivedVariable[];
  materials: TemplateMaterial[];
  operations: TemplateOperation[];
  tooling?: TemplateTooling[];
  pricing: TemplatePricing;
}

/* ------------------------------------------------------------------ *
 * Costing output
 * ------------------------------------------------------------------ */

export interface MaterialCostLine {
  key: string;
  label: string;
  materialId: string;
  materialName: string;
  mode: MaterialConsumption;
  uom: MaterialUom;
  blankWidthMm?: number;
  blankHeightMm?: number;
  perSheet?: number;
  orientation?: 'AS_IS' | 'ROTATED';
  utilisation?: number;
  wastePct: number;
  /** Purchase units actually bought — whole sheets/pieces where indivisible. */
  purchaseUnits: number;
  unitCost: number;
  cost: number;
}

export interface OperationCostLine {
  key: string;
  label: string;
  /** Null for an added operation that is not on the shop's list. */
  workCenterId: string | null;
  workCenterName: string;
  sequence: number;
  branch?: string | null;
  setupMinutes: number;
  runMinutes: number;
  /** After the work centre's minimum charge is applied. */
  chargedMinutes: number;
  machineCost: number;
  laborCost: number;
  cost: number;
  /** Typed on the line rather than part of the template. */
  added?: boolean;
}

export interface ToolingCostLine {
  key: string;
  label: string;
  toolingId: string;
  cost: number;
  amortized: boolean;
  /** True when the customer already owns the die and it was not charged. */
  reused: boolean;
}

export interface PriceResult {
  totalPrice: number;
  unitPrice: number;
  marginAmount: number;
  marginPct: number;
  /** Tooling billed as its own line, excluded from `unitPrice`. */
  separateToolingPrice: number;
  grandTotal: number;
}

/** What a linked die line did to a line's material cost. Reveals cost, so it travels with it. */
export interface DielineCostNote {
  dielineId: string;
  number: string;
  /** True when the material cost is the one measured from the die line. */
  used: boolean;
  /** Why it is not, in a sentence for a person. */
  problem: string | null;
  /** The size the box was drawn at for this line, when it is not the size saved on the die line. */
  redrawnAt: string | null;
  /** Materials on the line whose price nobody has confirmed with a supplier. */
  estimates: string[];
}

export interface CostBreakdown {
  templateId: string;
  templateVersion: number;
  quantity: number;
  parameters: Record<string, ExprValue>;

  materials: MaterialCostLine[];
  operations: OperationCostLine[];
  tooling: ToolingCostLine[];

  materialCost: number;
  machineCost: number;
  laborCost: number;
  amortizedToolingCost: number;
  separateToolingCost: number;

  directCost: number;
  /** The overhead rate actually applied, 0-1. */
  overheadPct: number;
  /** Whether that rate is the template's own or the shop-wide one. */
  overheadFrom: 'TEMPLATE' | 'SHOP';
  overheadCost: number;
  totalCost: number;
  unitCost: number;

  price: PriceResult;

  totalMinutes: number;
  /** Longest path through the routing, honouring concurrent branches. */
  criticalPathMinutes: number;

  /** Full evaluation scope, so a quote can explain itself six months later. */
  scope: Record<string, ExprValue>;
  warnings: string[];
  /**
   * Labels of supplier prices this run needed and was not given. The totals
   * above then leave out what the goods cost, so neither they nor the price
   * may be quoted.
   */
  missingPrices?: string[];
  /** Present when the line is costed from a die line. */
  dieline?: DielineCostNote;
  /** What the template's operations cost, and what a budget or an added one made of it. */
  operationsCost?: OperationsCost;
}

export interface PriceBreak {
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  unitCost: number;
  marginPct: number;
  /** In base currency; left out for people who may not see costs. */
  operationsCost?: OperationsCost;
}
