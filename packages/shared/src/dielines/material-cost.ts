import { isWholeUnit, type Material, type MaterialUom } from '../costing/types';
import { rotationAllowedFor } from '../costing/nesting';
import { signedArea } from './geometry';
import { LayoutError, layOutOnRoll, layOutOnSheets, type CutLayout } from './layout';
import type { DielineSpec } from './spec';
import type { DielineDrawing, DielinePart, DielinePartGroup } from './types';

/**
 * What one box costs in material, worked out from its die line.
 *
 * The amounts come from the drawing: every piece's real flat size, laid out on
 * the sheet or roll it is bought as, plus the spoilage the shop allows. They
 * are as exact as the drawing. The money is only as good as the price in the
 * catalog, so a price nobody has confirmed with a supplier is marked as an
 * estimate all the way to the total.
 */

/** Spoilage a new costing starts with: five boxes in a hundred. */
export const DEFAULT_SPOILAGE_PCT = 0.05;
/** Wet PVA on a wrapped surface, in grams a square metre. */
export const GLUE_GRAMS_PER_M2 = 120;
/** Satin ribbon for a drawer pull: through the wall and knotted or glued. */
const RIBBON_PULL_M = 0.15;
/** Unusable edge: 10 mm on a sheet and on both edges of a roll. */
const EDGE_MM = 10;
/** Between two pieces, for the knife. */
const GAP_MM = 3;

/** Which catalog material a layer is cut from, and what to allow for setting up. */
export interface DielineStockChoice {
  materialId: string;
  /** Sheets, or metres of roll, used up before the first good piece. */
  setupUnits?: number;
}

/** Something counted, not cut: magnets, ribbon, glue, a handle. */
export interface DielineCountedPart {
  key: string;
  label: string;
  /** In the material's own unit: pieces, metres or kilos. */
  perBox: number;
  materialId?: string | null;
  /** Not wanted on this box, or supplied by the customer, so not costed. */
  leftOut?: boolean;
}

/** How a die line is costed. Kept with the die line, so the figure can be worked out again. */
export interface DielineCostSetup {
  quantity: number;
  spoilagePct: number;
  /** By layer key, see `stockNeeds`. */
  stock: Record<string, DielineStockChoice>;
  parts: DielineCountedPart[];
  /** Printed sheets glued flat on to the board before it is cut: the same pieces again, from their own stock. */
  laminated?: DielineLaminate[];
}

/** A sheet glued on to a corrugated blank, such as a mailer's printed liner. */
export interface DielineLaminate {
  key: string;
  label: string;
}

/** One layer of the box: the pieces that are cut from the same stuff. */
export interface StockNeed {
  /** The material as the drawing names it: "Greyboard 2 mm". */
  key: string;
  label: string;
  group: DielinePartGroup;
  pieces: {
    partId: string;
    name: string;
    /** Flat size to buy for, with bleed. */
    widthMm: number;
    heightMm: number;
    perBox: number;
    /** The piece itself, without the corners and windows cut away. */
    netMm2: number;
  }[];
}

/** A catalog material with what is known about its price. */
export type PricedMaterial = Pick<Material, 'id' | 'name' | 'uom' | 'costPerUom' | 'sheetWidthMm' | 'sheetHeightMm' | 'grain'> & {
  /** When somebody last confirmed the price with a supplier; null while it is an estimate. */
  costConfirmedAt?: string | null;
};

export interface DielineMaterialLine {
  key: string;
  label: string;
  /** The parts of the drawing it covers; empty for counted parts. */
  pieces: { name: string; widthMm: number; heightMm: number; perBox: number; needed: number }[];
  materialId: string | null;
  materialName: string | null;
  uom: MaterialUom | null;
  unitCost: number;
  /** True while the price has not been confirmed with a supplier. */
  estimated: boolean;
  /** Whole sheets or pieces, or metres or kilos, for the whole job. */
  purchaseUnits: number;
  cost: number;
  costPerBox: number;
  /** Share of what is bought that ends up in good boxes, 0-1. Null for counted parts. */
  usedPct: number | null;
  layouts: CutLayout[];
  /** How the figure was worked out, one step to a line. */
  working: string[];
  /** Why there is no figure yet. */
  problem: string | null;
}

export interface DielineMaterialCost {
  quantity: number;
  spoilagePct: number;
  /** Boxes' worth of pieces cut, spoilage included. */
  cutFor: number;
  lines: DielineMaterialLine[];
  totalCost: number;
  costPerBox: number;
  /** False when a layer has no material, no price or does not fit: the total is then too low. */
  complete: boolean;
  /** Names of the materials whose price is still an estimate. */
  estimates: string[];
}

const cost4 = (n: number) => Math.round(n * 10_000) / 10_000;
const cents = (n: number) => Math.round(n * 100) / 100;
const mm = (n: number) => Math.round(n * 10) / 10;
const plain = (n: number, places = 2) => String(Number(n.toFixed(places)));
const s = (n: number) => (n === 1 ? '' : 's');

const pieceArea = (p: DielinePart) => Math.abs(signedArea(p.outline)) - p.holes.reduce((sum, h) => sum + Math.abs(signedArea(h)), 0);

/** The layers of a drawn box, each with the pieces cut from it. */
export function stockNeeds(drawing: DielineDrawing): StockNeed[] {
  const needs = new Map<string, StockNeed>();
  for (const p of drawing.parts) {
    const need = needs.get(p.material) ?? { key: p.material, label: p.material, group: p.group, pieces: [] };
    const bleed = p.bleed.length ? bleedOf(p) : 0;
    need.pieces.push({
      partId: p.id,
      name: p.name,
      widthMm: mm(p.blankWidthMm + 2 * bleed),
      heightMm: mm(p.blankHeightMm + 2 * bleed),
      perBox: p.perBox,
      netMm2: pieceArea(p),
    });
    needs.set(p.material, need);
  }
  return [...needs.values()];
}

/** Whether this box is cut from corrugated board, which is printed on a sheet glued to it. */
export const takesLaminate = (drawing: DielineDrawing): boolean => stockNeeds(drawing).some(isCorrugated);
const isCorrugated = (need: StockNeed): boolean => need.group === 'carton' && need.key.includes('corrugated');

/** Every layer that is bought: the ones drawn, and the sheets glued on to the board. */
export function costedLayers(drawing: DielineDrawing, setup: Pick<DielineCostSetup, 'laminated'>): StockNeed[] {
  const drawn = stockNeeds(drawing);
  const board = drawn.find(isCorrugated);
  if (!board) return drawn;
  return [...drawn, ...(setup.laminated ?? []).map((sheet) => ({ ...board, key: `laminated:${sheet.key}`, label: sheet.label }))];
}

/** How far the colour runs past the cut, read back from the bleed line. */
function bleedOf(p: DielinePart): number {
  const xs = p.bleed.flatMap((b) => b.points.map((q) => q.x));
  return Math.max(0, -Math.min(...xs));
}

/** What the drawing says is counted rather than cut, for a person to put a material to. */
export function countedParts(spec: DielineSpec, drawing: DielineDrawing): DielineCountedPart[] {
  const out: DielineCountedPart[] = [];
  const magnets = drawing.parts.reduce((n, p) => n + p.magnets.length * p.perBox, 0);
  if (magnets) out.push({ key: 'magnets', label: 'Magnets, 10 mm', perBox: magnets });
  if (spec.style === 'rigid_drawer' && (spec.pull ?? 'ribbon') === 'ribbon') {
    out.push({ key: 'ribbon', label: 'Ribbon pull, 20 mm', perBox: RIBBON_PULL_M });
  }
  if (spec.style === 'rigid_collapsible' && spec.height_mm) {
    out.push({ key: 'tape', label: 'Self-adhesive corner tape', perBox: cost4((4 * spec.height_mm) / 1000) });
  }
  const wrapped = drawing.parts.filter((p) => p.group === 'covering').reduce((a, p) => a + pieceArea(p) * p.perBox, 0);
  if (wrapped) out.push({ key: 'glue', label: 'Glue', perBox: cost4((wrapped / 1e6) * (GLUE_GRAMS_PER_M2 / 1000)) });
  return out;
}

/** The set-up a die line starts with, or the one it has, brought up to date with its drawing. */
export function costSetupFor(spec: DielineSpec, drawing: DielineDrawing, saved?: Partial<DielineCostSetup> | null): DielineCostSetup {
  const drawn = countedParts(spec, drawing);
  const kept = new Map((saved?.parts ?? []).map((p) => [p.key, p]));
  const keys = new Set(drawn.map((p) => p.key));
  return {
    quantity: saved?.quantity ?? 100,
    spoilagePct: saved?.spoilagePct ?? DEFAULT_SPOILAGE_PCT,
    stock: saved?.stock ?? {},
    parts: [
      // The amount follows the drawing; the material is what a person chose.
      ...drawn.map((p) => ({ ...p, materialId: kept.get(p.key)?.materialId ?? null, leftOut: kept.get(p.key)?.leftOut ?? false })),
      ...(saved?.parts ?? []).filter((p) => !keys.has(p.key) && !DRAWN_KEYS.has(p.key)),
    ],
    ...(saved?.laminated?.length ? { laminated: saved.laminated } : {}),
  };
}

/** Keys that only ever come from a drawing, so a stale one is dropped when the box changes. */
const DRAWN_KEYS = new Set(['magnets', 'ribbon', 'tape', 'glue']);

/** Works out what a job of `setup.quantity` boxes takes and costs. Never throws: what cannot be worked out says why. */
export function costDielineMaterials(drawing: DielineDrawing, setup: DielineCostSetup, materials: Record<string, PricedMaterial>): DielineMaterialCost {
  const quantity = Math.max(1, Math.round(setup.quantity));
  const spoilagePct = Math.min(1, Math.max(0, setup.spoilagePct));
  // Rounded first, so 100 x 1.05 does not become 106 on a float.
  const cutFor = Math.ceil(Math.round(quantity * (1 + spoilagePct) * 1e6) / 1e6);
  const lines = [
    ...costedLayers(drawing, setup).map((need) => cutLine(need, setup.stock[need.key], materials, quantity, cutFor)),
    ...setup.parts.filter((part) => !part.leftOut).map((part) => countedLine(part, materials, quantity, cutFor)),
  ];
  const totalCost = cents(lines.reduce((sum, l) => sum + l.cost, 0));
  return {
    quantity,
    spoilagePct,
    cutFor,
    lines,
    totalCost,
    costPerBox: cost4(totalCost / quantity),
    complete: lines.length > 0 && lines.every((l) => !l.problem),
    estimates: [...new Set(lines.filter((l) => l.estimated && l.materialName && !l.problem).map((l) => l.materialName as string))],
  };
}

function cutLine(
  need: StockNeed,
  choice: DielineStockChoice | undefined,
  materials: Record<string, PricedMaterial>,
  quantity: number,
  cutFor: number,
): DielineMaterialLine {
  const pieces = need.pieces.map(({ name, widthMm, heightMm, perBox }) => ({ name, widthMm, heightMm, perBox, needed: perBox * cutFor }));
  const material = choice ? materials[choice.materialId] : undefined;
  const line = blankLine(need.key, need.label, material, pieces);
  if (!material) return { ...line, problem: choice ? 'Its material has been removed from the catalog.' : 'Choose what it is cut from.' };
  const sheet = material.uom === 'SHEET' && material.sheetWidthMm && material.sheetHeightMm;
  const roll = material.uom === 'METRE' && material.sheetWidthMm;
  if (!sheet && !roll) {
    return {
      ...line,
      problem:
        material.uom === 'METRE'
          ? `Give ${material.name} its roll width in the catalog.`
          : `${material.name} is not bought by the sheet or off a roll, so pieces cannot be laid out on it.`,
    };
  }
  const options = { marginMm: EDGE_MM, gapMm: GAP_MM, allowRotation: rotationAllowedFor(material.grain) };
  const asked = need.pieces.map((p) => ({ id: p.name, widthMm: p.widthMm, heightMm: p.heightMm, needed: p.perBox * cutFor }));
  let layouts: CutLayout[];
  try {
    layouts = sheet
      ? layOutOnSheets(asked, { widthMm: material.sheetWidthMm as number, heightMm: material.sheetHeightMm as number }, options)
      : layOutOnRoll(asked, material.sheetWidthMm as number, options);
  } catch (err) {
    if (!(err instanceof LayoutError)) throw err;
    return { ...line, problem: err.message };
  }
  const setup = Math.max(0, choice?.setupUnits ?? 0);
  const cut = layouts.reduce((sum, l) => sum + l.count * (sheet ? 1 : l.heightMm / 1000), 0);
  const purchaseUnits = sheet ? Math.ceil(cut + setup) : cost4(cut + setup);
  const bought = purchaseUnits * (sheet ? (material.sheetWidthMm as number) * (material.sheetHeightMm as number) : (material.sheetWidthMm as number) * 1000);
  const good = need.pieces.reduce((sum, p) => sum + p.netMm2 * p.perBox, 0) * quantity;
  const unit = sheet ? 'sheet' : 'm';
  const working = [
    ...pieces.map((p) => `${p.name}: ${plain(p.widthMm, 1)} x ${plain(p.heightMm, 1)} mm, ${p.perBox} a box, ${p.needed} to cut.`),
    ...describeLayouts(layouts, Boolean(sheet)),
    ...(setup ? [`${plain(setup)} ${unit}${sheet ? s(setup) : ''} for setting up.`] : []),
    `${plain(purchaseUnits)} ${unit}${sheet ? s(purchaseUnits) : ''} of ${sheet ? `${material.sheetWidthMm} x ${material.sheetHeightMm} mm` : `${material.sheetWidthMm} mm roll`} at ${plain(material.costPerUom, 4)} = ${purchaseCost(purchaseUnits, material)}.`,
  ];
  return priced(line, material, purchaseUnits, quantity, { usedPct: Math.round((good / bought) * 1000) / 1000, layouts, working });
}

function countedLine(part: DielineCountedPart, materials: Record<string, PricedMaterial>, quantity: number, cutFor: number): DielineMaterialLine {
  const material = part.materialId ? materials[part.materialId] : undefined;
  const line = blankLine(`part:${part.key}`, part.label, material, []);
  if (!material) return { ...line, problem: part.materialId ? 'Its material has been removed from the catalog.' : 'Choose what it is taken from.' };
  const total = part.perBox * cutFor;
  const purchaseUnits = isWholeUnit(material.uom) ? Math.ceil(Math.round(total * 1e6) / 1e6) : cost4(total);
  const words = { EACH: 'pieces', SHEET: 'sheets', METRE: 'm', KG: 'kg', M2: 'm²', M3: 'm³', AMOUNT: 'in money' }[material.uom];
  return priced(line, material, purchaseUnits, quantity, {
    usedPct: null,
    layouts: [],
    working: [`${plain(part.perBox, 4)} ${words} a box x ${cutFor} = ${plain(purchaseUnits, 3)} at ${plain(material.costPerUom, 4)} = ${purchaseCost(purchaseUnits, material)}.`],
  });
}

const blankLine = (key: string, label: string, material: PricedMaterial | undefined, pieces: DielineMaterialLine['pieces']): DielineMaterialLine => ({
  key,
  label,
  pieces,
  materialId: material?.id ?? null,
  materialName: material?.name ?? null,
  uom: material?.uom ?? null,
  unitCost: material?.costPerUom ?? 0,
  estimated: Boolean(material) && !material?.costConfirmedAt,
  purchaseUnits: 0,
  cost: 0,
  costPerBox: 0,
  usedPct: null,
  layouts: [],
  working: [],
  problem: null,
});

const purchaseCost = (units: number, material: PricedMaterial) => cents(units * material.costPerUom).toFixed(2);

const priced = (
  line: DielineMaterialLine,
  material: PricedMaterial,
  purchaseUnits: number,
  quantity: number,
  found: Pick<DielineMaterialLine, 'usedPct' | 'layouts' | 'working'>,
): DielineMaterialLine => {
  const cost = cost4(purchaseUnits * material.costPerUom);
  return {
    ...line,
    ...found,
    purchaseUnits,
    cost,
    costPerBox: cost4(cost / quantity),
    problem: material.costPerUom > 0 ? null : `${material.name} has no price in the catalog.`,
  };
};

/** "24 sheets with 4 Tray board and 2 Case lid board each." */
function describeLayouts(layouts: CutLayout[], sheet: boolean): string[] {
  const shown = layouts.slice(0, 6).map((l) => {
    const counts = new Map<string, number>();
    for (const p of l.placed) counts.set(p.id, (counts.get(p.id) ?? 0) + 1);
    const what = [...counts].map(([id, n]) => `${n} ${id.toLowerCase()}`).join(' and ');
    return sheet ? `${l.count} sheet${s(l.count)} with ${what}${l.count === 1 ? '' : ' each'}.` : `${l.count} row${s(l.count)} ${mm(l.heightMm)} mm long with ${what}${l.count === 1 ? '' : ' each'}.`;
  });
  return layouts.length > 6 ? [...shown, `${layouts.length - 6} more layouts for the last pieces.`] : shown;
}
