import type { Material, Tooling, WorkCenter } from '../../types';

/**
 * Primitives more than one starter uses. They are defined once so that two
 * starters naming the same thing agree on it exactly: installing both into a
 * tenant matches the second one onto the rows the first one created.
 *
 * Every rate in the starter library is a placeholder in AED, shaped like a
 * small UAE shop. Replace them with your own prices before trusting a quote.
 */

export const PVA_GLUE: Material = {
  id: 'glue-pva',
  sku: 'GLUE-PVA',
  name: 'PVA adhesive',
  uom: 'KG',
  costPerUom: 15.5,
};

export const LAMINATOR: WorkCenter = {
  id: 'laminator',
  name: 'Laminator',
  setupMinutes: 20,
  machineCostPerHour: 90,
  laborCostPerHour: 22,
  minChargeMinutes: 20,
  dailyCapacityMinutes: 480,
};

export const DIE_CUTTER: WorkCenter = {
  id: 'diecutter',
  name: 'Die-cutter',
  setupMinutes: 35,
  machineCostPerHour: 120,
  laborCostPerHour: 22,
  scrapPct: 0.03,
  minChargeMinutes: 30,
  dailyCapacityMinutes: 480,
};

export const QC_PACK: WorkCenter = {
  id: 'qc-pack',
  name: 'QC and packing',
  setupMinutes: 5,
  machineCostPerHour: 0,
  laborCostPerHour: 18,
  dailyCapacityMinutes: 960,
};

/** Two fitters and a van, out of the workshop. */
export const SITE_INSTALL: WorkCenter = {
  id: 'site-install',
  name: 'Site install crew',
  setupMinutes: 45,
  machineCostPerHour: 40,
  laborCostPerHour: 70,
  minChargeMinutes: 120,
  dailyCapacityMinutes: 480,
};

/* ------------------------------------------------------------------ *
 * Finishing and bought-in primitives, shared by the rigid box and the
 * luxury packaging starters. Every rate is an AED placeholder.
 * ------------------------------------------------------------------ */

/** One platen press does both hot-foil stamping and blind debossing. */
export const FOIL_PRESS: WorkCenter = {
  id: 'foil-press',
  name: 'Foil and deboss platen',
  setupMinutes: 30,
  machineCostPerHour: 70,
  laborCostPerHour: 20,
  scrapPct: 0.02,
  minChargeMinutes: 30,
  dailyCapacityMinutes: 480,
};

/**
 * Bought by the metre of a 640 mm roll. A template works out how much of
 * the roll's width one hit uses, so a small logo costs a strip, not a metre.
 */
export const HOT_FOIL_GOLD: Material = {
  id: 'hot-foil-gold',
  sku: 'FOIL-GOLD-640',
  name: 'Hot-stamping foil, gold, 640 mm roll',
  uom: 'METRE',
  costPerUom: 4.5,
  wastePct: 0.1,
};

export const FOIL_BLOCK: Tooling = {
  id: 'foil-block',
  name: 'Foil stamping block',
  cost: 350,
  amortize: true,
  reusable: true,
};

export const DEBOSS_BLOCK: Tooling = {
  id: 'deboss-block',
  name: 'Deboss block',
  cost: 450,
  amortize: true,
  reusable: true,
};

/**
 * A unit worth one dirham, for prices a shop pays someone else: a factory's
 * unit price, or the freight and duty on an order. A template line that uses
 * it puts the supplier price in its quantity formula, so the cost lands in
 * the breakdown as materials and still gets overhead and margin on top.
 */
export const BOUGHT_IN_AED: Material = {
  id: 'bought-in-aed',
  sku: 'BOUGHT-IN-AED',
  name: 'Bought-in cost (AED 1 a unit)',
  uom: 'AMOUNT',
  costPerUom: 1,
};
