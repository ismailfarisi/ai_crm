import type { GuardrailViolation } from '../quotes/guardrails';
import type { QuoteLineItem, QuoteTotals } from '../quotes/types';
import type { GrainDirection } from './nesting';
import type { OperationsPer } from './operations';
import type { QuickCostBreakdown } from './quick';
import type {
  BlankPreviewKind,
  DerivedVariable,
  MaterialUom,
  PriceBreak,
  TemplateMaterial,
  TemplateOperation,
  TemplateParameter,
  TemplatePricing,
  TemplateTooling,
} from './types';

/** Wire shapes for the catalog endpoints — what the web client actually receives. */

/** A stock material a product is made from. */
export interface MaterialDto {
  id: string;
  sku: string | null;
  name: string;
  uom: MaterialUom;
  costPerUom: number;
  /** Required when `uom` is SHEET; the sheet the nesting engine lays blanks on. */
  sheetWidthMm: number | null;
  sheetHeightMm: number | null;
  grain: GrainDirection;
  /** Fraction, 0–1, added to every calculated quantity. */
  wastePct: number;
  /** When a person last confirmed the price with a supplier; null while it is an estimate. */
  costConfirmedAt: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A machine or bench that operations are scheduled and costed against. */
export interface WorkCenterDto {
  id: string;
  name: string;
  setupMinutes: number;
  machineCostPerHour: number;
  laborCostPerHour: number;
  /** Fraction, 0–1, of output lost at this operation. */
  scrapPct: number;
  minChargeMinutes: number;
  dailyCapacityMinutes: number;
  /** What it usually costs, for work priced by the piece or the job rather than the hour. */
  usualCost: number | null;
  usualCostPer: OperationsPer | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A one-off cost such as a cutting forme or a print plate. */
export interface ToolingDto {
  id: string;
  name: string;
  cost: number;
  /** Spread across the run rather than charged whole to the first order. */
  amortize: boolean;
  /** Kept for the customer's next order instead of remade each time. */
  reusable: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CatalogItemDto {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  /** Copied onto quote lines as their Arabic description. */
  descriptionAr: string | null;
  uom: string;
  listPrice: number;
  /** Zeroed by the API for an actor without `quote:view_cost`. */
  standardCost: number;
  taxRate: number;
  leadTimeDays: number;
  isActive: boolean;
  showPriceToCustomers: boolean;
  /** The stock this product is sold from; null when it is not kept in stock. */
  stockMaterialId?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * A specific, immutable template version.
 *
 * `materials`, `operations`, `tooling` and `pricing` come back empty for an
 * actor without `quote:view_cost` — a bill of materials reverses straight into
 * the cost base. `parameters` always survives, because the picker form needs it.
 */
export interface ProductTemplateDto {
  id: string;
  templateKey: string;
  version: number;
  isCurrent: boolean;
  name: string;
  description: string | null;
  currency: string;
  blankPreview: BlankPreviewKind | null;
  parameters: TemplateParameter[];
  derived: DerivedVariable[];
  materials: TemplateMaterial[];
  operations: TemplateOperation[];
  tooling: TemplateTooling[];
  pricing: TemplatePricing;
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedLinesDto {
  lines: QuoteLineItem[];
  totals: QuoteTotals;
  /** Costing notes worth showing, e.g. a layout wasting most of a sheet. */
  warnings: string[];
  leadTimeDays: number;
  violations: GuardrailViolation[];
}

export interface TemplatePriceBreaksDto {
  templateId: string;
  templateVersion: number;
  /** Empty while `missingPrices` names something. */
  breaks: PriceBreak[];
  warnings: string[];
  leadTimeDays: number;
  /** Supplier prices still to be typed before the template can be priced. */
  missingPrices?: string[];
}

export interface QuoteGuardrailsDto {
  violations: GuardrailViolation[];
  totals: QuoteTotals;
}

/** A material or machine a quick costing can name, with the rate it is costed at. */
export interface QuickCostOptionsDto {
  materials: Array<Pick<MaterialDto, 'id' | 'sku' | 'name' | 'uom' | 'costPerUom' | 'wastePct'>>;
  workCenters: Array<{
    id: string;
    name: string;
    /** Machine plus labour, per hour. */
    ratePerHour: number;
    minChargeMinutes: number;
    usualCost: number | null;
    usualCostPer: OperationsPer | null;
  }>;
  /** Overhead % a new quick costing starts with, 0-1. */
  defaultOverheadPct: number;
  /** The margin the suggested price aims for, 0-1: the shop's margin floor. */
  targetMarginPct: number;
  /** For goods bought and resold: the overhead a new one starts with. */
  tradeOverheadPct: number;
  /** The margin set for them; null when nobody has, and `targetMarginPct` is used. */
  tradeMarginPct: number | null;
  /** Whether the floor is switched on, so the editor can say "floor" or "target". */
  floorEnforced: boolean;
}

export interface QuickCostPreviewDto {
  /** In the base currency, like the catalog rates it is built from. */
  breakdown: QuickCostBreakdown;
  /**
   * How much of the quote's currency one unit of base currency is worth; 1
   * when they are the same. The margin, subtotal and suggested price below
   * are in the quote's currency.
   */
  currencyFactor: number;
  /** Margin at the price on the line, as a fraction of its subtotal; null with no price. */
  marginPct: number | null;
  marginAmount: number | null;
  subtotal: number;
  targetMarginPct: number;
  /** Lowest unit price that keeps the target margin after the line's discount. */
  suggestedUnitPrice: number | null;
}
