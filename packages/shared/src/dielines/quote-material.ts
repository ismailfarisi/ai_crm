import { z } from 'zod';
import type { ExprValue } from '../costing/expression';
import type { MaterialSwap } from '../costing/engine';
import type { QuickCostDieline } from '../costing/quick';
import type { DielineCostNote, Material, MaterialCostLine } from '../costing/types';
import { buildDieline } from './build';
import { dielineSpecFromCosting } from './from-costing';
import {
  costDielineMaterials,
  costedLayers,
  costSetupFor,
  takesLaminate,
  type DielineCostSetup,
  type DielineMaterialCost,
  type PricedMaterial,
  type StockNeed,
} from './material-cost';
import type { DielineSpec } from './spec';
import type { DielineDrawing, DielinePartGroup } from './types';

/** What a template line is cut for. A lining is its own layer: it is seldom cut from what covers the outside. */
type LayerRole = DielinePartGroup | 'lining';

/**
 * Puts what a die line measures into the CRM's existing costing.
 *
 * Only the material changes. Labour, machines, tooling, overhead and margin
 * are the template's or the estimator's, exactly as without a die line. A
 * figure that would leave something out is never used: the line keeps its
 * template estimate, or claims no cost, and says why.
 */

/** A saved die line, as far as costing needs it. */
export interface CostableDieline {
  id: string;
  number: string;
  spec: DielineSpec;
  costSetup?: Partial<DielineCostSetup> | null;
}

/** Which layer, or counted part, each material line of a box template stands for. Lines not named here stay as they are. */
type TemplateLayers = {
  cut: Record<string, LayerRole>;
  counted?: Record<string, string>;
  /** Lines for a sheet glued flat on to the board: the same pieces again, from their own stock. */
  laminated?: string[];
};
const TEMPLATE_LAYERS: Record<string, TemplateLayers> = {
  'rigid-box': {
    cut: { board_base: 'board', board_lid: 'board', wrap_base: 'covering', wrap_lid: 'covering' },
    counted: { glue: 'glue', magnets: 'magnets', ribbon: 'ribbon' },
  },
  'handmade-rigid-box': {
    cut: {
      board: 'board',
      cover_pu: 'covering',
      cover_specialty: 'covering',
      cover_printed: 'covering',
      lining_paper: 'lining',
      lining_velvet: 'lining',
      insert_board: 'insert',
      insert_foam: 'insert',
    },
    counted: { glue: 'glue', closure_magnet: 'magnets' },
  },
  'rigid-cylinder': {
    cut: { tube: 'board', collar_tube: 'board', discs: 'board', body_wrap: 'covering', lid_wrap: 'covering', disc_wrap: 'covering', collar_wrap: 'covering', eva: 'insert' },
    counted: { glue: 'glue', ribbon: 'ribbon' },
  },
  'eflute-mailer': { cut: { board: 'carton' }, laminated: ['liner'] },
  'rsc-carton': { cut: { board_single: 'carton', board_double: 'carton' } },
  'folded-card': { cut: { card: 'carton' } },
  'paper-bag': { cut: { kraft_sheet: 'carton', art_sheet: 'carton' } },
};

/** Whether lines of this template can take their material from a die line. */
export const templateTakesDieline = (templateKey: string): boolean => templateKey in TEMPLATE_LAYERS;

/**
 * The saved description with the sizes, and the board and folds, a quote line
 * was priced with, so a changed line is drawn again.
 */
export function specAtLineSize(
  spec: DielineSpec,
  templateKey: string,
  parameters: Record<string, ExprValue>,
): { spec: DielineSpec; changed: boolean } | null {
  const line = dielineSpecFromCosting(templateKey, parameters, spec.title);
  if (!line) return null;
  const next: DielineSpec = { ...spec };
  let changed = false;
  // The same number inside or outside is a different box.
  const measuredAlike = (spec.sizes_are ?? 'inside') === (line.sizes_are ?? spec.sizes_are ?? 'inside');
  for (const key of ['length_mm', 'width_mm', 'height_mm'] as const) {
    if (line[key] == null || (line[key] === spec[key] && measuredAlike)) continue;
    next[key] = line[key];
    changed = true;
  }
  if (changed && line.sizes_are) next.sizes_are = line.sizes_are;
  // Only where the thickness is something the line was priced with.
  if ((parameters.board_thickness_mm ?? parameters.wall_mm) !== undefined && line.board_thickness_mm != null && line.board_thickness_mm !== spec.board_thickness_mm) {
    next.board_thickness_mm = line.board_thickness_mm;
    changed = true;
  }
  if (line.lid_height_mm != null && line.lid_height_mm !== spec.lid_height_mm && (parameters.lid_height_mm !== undefined || next.height_mm !== spec.height_mm)) {
    next.lid_height_mm = line.lid_height_mm;
    changed = true;
  }
  for (const [key, value] of Object.entries(followedOptions(templateKey, parameters, line, spec))) {
    if (JSON.stringify(value) === JSON.stringify(spec[key as keyof DielineSpec])) continue;
    Object.assign(next, { [key]: value });
    changed = true;
  }
  return { spec: next, changed };
}

/** Thicker than this is two flutes: the thickest single C flute is 5 mm. */
const DOUBLE_WALL_OVER_MM = 5;

/** Options that change what is cut and that the template itself buys for, so the line has the last word on them. */
function followedOptions(templateKey: string, parameters: Record<string, ExprValue>, line: DielineSpec, spec: DielineSpec): Partial<DielineSpec> {
  switch (templateKey) {
    case 'rigid-box':
      // Another covering turns in by its own amount.
      return line.turn_in_mm != null && coveringOf(spec) === coveringOf(line) ? { turn_in_mm: line.turn_in_mm } : {};
    case 'handmade-rigid-box':
      return line.insert?.kind === 'foam' && spec.insert?.kind === 'foam' && line.insert.thickness_mm != null
        ? { insert: { ...spec.insert, thickness_mm: line.insert.thickness_mm } }
        : {};
    case 'rigid-cylinder':
      return parameters.collar_height_mm !== undefined && line.reveal_mm != null && spec.style === 'rigid_shoulder' ? { reveal_mm: line.reveal_mm } : {};
    case 'rsc-carton': {
      const double = (line.board_thickness_mm ?? 0) > DOUBLE_WALL_OVER_MM;
      // The caliper somebody measured stays, as long as it is the same kind of board.
      return parameters.board === undefined || double === (spec.board_thickness_mm ?? 0) > DOUBLE_WALL_OVER_MM
        ? {}
        : { board: line.board, board_thickness_mm: line.board_thickness_mm };
    }
    case 'folded-card':
      return parameters.fold === undefined ? {} : { fold: line.fold };
    case 'paper-bag':
      return parameters.paper === undefined || (line.board === 'kraft_paper') === (spec.board === 'kraft_paper')
        ? {}
        : { board: line.board, board_thickness_mm: null };
    default:
      return {};
  }
}

const coveringOf = (spec: DielineSpec) => spec.covering ?? 'printed_paper';
const COVERING_WORDS = { none: 'no covering', printed_paper: 'printed paper', specialty_paper: 'specialty paper', pu_leather: 'PU leather', fabric: 'fabric' };

/** Where the line and its die line are no longer the same box, in a way only a person can settle. Null when they agree. */
function optionClash(templateKey: string, line: DielineSpec, spec: DielineSpec, drawing: DielineDrawing): string | null {
  const differ = (onLine: string, onDieline: string) => `The line has ${onLine} and the die line has ${onDieline}. Change one to match the other.`;
  if (templateKey === 'rigid-cylinder') {
    const collar = spec.style === 'rigid_shoulder' || Boolean(spec.collar);
    const wanted = line.style === 'rigid_shoulder';
    return collar === wanted ? null : differ(wanted ? 'a collar' : 'no collar', wanted ? 'none' : 'one');
  }
  if (templateKey !== 'handmade-rigid-box') return null;
  if (coveringOf(line) !== coveringOf(spec)) return differ(COVERING_WORDS[coveringOf(line)], COVERING_WORDS[coveringOf(spec)]);
  const lining = (s: DielineSpec) => (!s.lining ? 'no lining' : s.lining === 'paper' ? 'a paper lining' : 'a soft lining');
  if (lining(line) !== lining(spec)) return differ(lining(line), lining(spec));
  if (line.style === 'rigid_magnetic' && !drawing.parts.some((p) => p.magnets.length)) return differ('a magnetic closure', 'no magnets');
  const insert = (s: DielineSpec) => (!s.insert || s.insert.kind === 'none' ? 'no insert' : s.insert.kind === 'foam' ? 'a foam insert' : 'a board insert');
  // An insert only the line has stays at the template's figure.
  if (insert(spec) !== 'no insert' && insert(line) !== insert(spec)) return differ(insert(line), insert(spec));
  return null;
}

const sheetStock = (m: PricedMaterial | undefined): boolean =>
  Boolean(m && ((m.uom === 'SHEET' && m.sheetWidthMm && m.sheetHeightMm) || (m.uom === 'METRE' && m.sheetWidthMm)));

/** A layer's name without its thickness: the same stuff, whatever the caliper says. */
const kindOf = (need: StockNeed): string => need.key.replace(/,?( about)? [\d.]+ mm$/, '');

/** The first board, covering and insert, and the lining. Any other layer is something no template line is for. */
function layersByRole(layers: StockNeed[]): Map<LayerRole, StockNeed> {
  const found = new Map<LayerRole, StockNeed>();
  for (const need of layers) {
    const role: LayerRole = need.group === 'covering' && need.pieces.every((p) => p.partId.endsWith('-liner')) ? 'lining' : need.group;
    if (!found.has(role)) found.set(role, need);
  }
  return found;
}

/** A material line the template buys for this line's own options. Lines its conditions leave out are not passed. */
type BoughtLine = { key: string; label: string; materialId: string };

/**
 * Layers with nothing chosen take the sheet or roll the template buys for that
 * layer, when there is exactly one it can be. `line` is the box the template
 * line describes: its stock is no use for a die line of another material.
 */
function withTemplateStock(
  drawing: DielineDrawing,
  setup: DielineCostSetup,
  layers: TemplateLayers,
  lines: BoughtLine[],
  line: DielineSpec,
  materials: Record<string, PricedMaterial>,
): { setup: DielineCostSetup; unsettled: Map<string, string> } {
  const stock = { ...setup.stock };
  const unsettled = new Map<string, string>();
  const described = layersByRole(costedLayers(buildDieline(line), {}));
  for (const [role, need] of layersByRole(costedLayers(drawing, {}))) {
    const bought = lines.filter((l) => layers.cut[l.key] === role);
    const as = described.get(role);
    if (stock[need.key] || !bought.length || !as || kindOf(as) !== kindOf(need)) continue;
    const ids = [...new Set(bought.map((l) => l.materialId))];
    const loose = ids.find((id) => !sheetStock(materials[id]));
    const names = ids.map((id) => materials[id]?.name ?? 'a deleted material');
    if (ids.length > 1) unsettled.set(need.key, `The template buys ${names.join(' and ')} for this layer. Choose on the die line what it is cut from.`);
    else if (loose) unsettled.set(need.key, `The template buys ${names[0]}, which is not a sheet or a roll with a width. Choose on the die line what it is cut from.`);
    else stock[need.key] = { materialId: ids[0] };
  }

  const glued = takesLaminate(drawing) ? lines.filter((l) => layers.laminated?.includes(l.key)) : [];
  const laminated = [...(setup.laminated ?? [])];
  for (const l of glued) {
    if (!laminated.some((sheet) => sheet.key === l.key)) laminated.push({ key: l.key, label: l.label });
    stock[`laminated:${l.key}`] ??= { materialId: l.materialId };
  }
  return { setup: { ...setup, stock, ...(laminated.length ? { laminated } : {}) }, unsettled };
}

/**
 * The set-up a die line drawn from a template line starts with: its quantity,
 * and the stock the template buys. `lines` are the materials that line was
 * costed with, not every one the template can use.
 */
export function costSetupFromTemplate(
  templateKey: string,
  spec: DielineSpec,
  quantity: number,
  lines: BoughtLine[],
  materials: Record<string, PricedMaterial>,
): DielineCostSetup | null {
  const layers = TEMPLATE_LAYERS[templateKey];
  const drawing = buildDieline(spec);
  if (!layers || !drawing.parts.length) return null;
  return withTemplateStock(drawing, { ...costSetupFor(spec, drawing), quantity }, layers, lines, spec, materials).setup;
}

const firstProblem = (drawing: DielineDrawing): string => drawing.checks.find((c) => c.status === 'fail')?.message ?? 'It cannot be drawn.';

const asMaterialLines = (measured: DielineMaterialCost): MaterialCostLine[] =>
  measured.lines.map((l, i) => ({
    key: `dieline_${i + 1}`,
    label: l.label,
    materialId: l.materialId as string,
    materialName: l.materialName as string,
    mode: 'FIXED' as const,
    uom: l.uom as Material['uom'],
    ...(l.usedPct === null ? {} : { utilisation: l.usedPct }),
    wastePct: measured.spoilagePct,
    purchaseUnits: Math.round(l.purchaseUnits * 1000) / 1000,
    unitCost: l.unitCost,
    cost: l.cost,
  }));

const estimatesIn = (lines: { materialId: string; name: string; cost: number }[], materials: Record<string, PricedMaterial>): string[] => [
  ...new Set(lines.filter((l) => l.cost > 0 && !materials[l.materialId]?.costConfirmedAt).map((l) => l.name)),
];

/**
 * For a line costed from a template: swaps the template's estimate of each
 * layer the die line draws for the measured one, at every quantity asked.
 */
export function dielineMaterialSwap(
  dieline: CostableDieline,
  templateKey: string,
  parameters: Record<string, ExprValue>,
  materials: Record<string, PricedMaterial>,
): MaterialSwap {
  const layers = TEMPLATE_LAYERS[templateKey];
  const at = layers ? specAtLineSize(dieline.spec, templateKey, parameters) : null;
  const asLine = dielineSpecFromCosting(templateKey, parameters, dieline.spec.title);
  const drawing = at ? buildDieline(at.spec) : null;

  return (lines, quantity) => {
    const note = (used: boolean, problem: string | null, on: MaterialCostLine[]): DielineCostNote => ({
      dielineId: dieline.id,
      number: dieline.number,
      used,
      problem,
      redrawnAt: at?.changed && drawing ? drawing.sizeLabel : null,
      estimates: estimatesIn(on.map((l) => ({ ...l, name: l.materialName })), materials),
    });
    const keep = (problem: string) => ({ lines, dieline: note(false, problem, lines) });

    if (!layers || !at || !asLine || !drawing) return keep('This template has no box a die line can measure.');
    if (!drawing.ok) return keep(`${at.changed ? 'The box cannot be made at the size of this line' : 'The die line has a check to fix'}: ${firstProblem(drawing)}`);
    const groups = new Set(drawing.parts.map((p) => p.group));
    const body = (['board', 'carton'] as const).filter((g) => groups.has(g));
    if (!body.length || !body.every((g) => Object.values(layers.cut).includes(g))) return keep('The die line is a different kind of box from this line.');
    // Bought ready-made: its price already has the material in it.
    if (!lines.some((l) => body.some((g) => layers.cut[l.key] === g))) return keep('This line buys the box in, so there is no material to measure.');
    const clash = optionClash(templateKey, asLine, at.spec, drawing);
    if (clash) return keep(clash);

    const { setup, unsettled } = withTemplateStock(drawing, costSetupFor(at.spec, drawing, dieline.costSetup), layers, lines, asLine, materials);
    // A counted part nobody has put a material to keeps the template's own figure for it.
    const estimatedByTemplate = new Set(
      Object.entries(layers.counted ?? {}).flatMap(([key, part]) => (lines.some((l) => l.key === key) ? [part] : [])),
    );
    const parts = setup.parts.filter((p) => p.leftOut || p.materialId || !estimatedByTemplate.has(p.key));
    const measured = costDielineMaterials(drawing, { ...setup, quantity, parts }, materials);
    const gap = measured.lines.find((l) => l.problem);
    if (gap) return keep(`${gap.label}: ${unsettled.get(gap.key) ?? gap.problem}`);

    const taken = new Set(parts.map((p) => p.key));
    const kept = lines.filter((l) => {
      const role = layers.cut[l.key];
      if (role) return !groups.has(role === 'lining' ? 'covering' : role);
      if (layers.laminated?.includes(l.key)) return !takesLaminate(drawing);
      const part = layers.counted?.[l.key];
      return !part || !taken.has(part);
    });
    const next = [...asMaterialLines(measured), ...kept];
    return { lines: next, dieline: note(true, null, next) };
  };
}

/** For a typed line: what its die line takes for the line's whole quantity, at the size it is saved at. */
export function dielineForQuickCost(dieline: CostableDieline, quantity: number, materials: Record<string, PricedMaterial>): QuickCostDieline {
  const drawing = buildDieline(dieline.spec);
  const measured = drawing.ok ? costDielineMaterials(drawing, { ...costSetupFor(dieline.spec, drawing, dieline.costSetup), quantity }, materials) : null;
  const gap = measured?.lines.find((l) => l.problem);
  const problem = !measured ? `${dieline.number} has a check to fix: ${firstProblem(drawing)}` : gap ? `${dieline.number} has no cost yet. ${gap.label}: ${gap.problem}` : null;
  const lines = problem || !measured ? [] : asMaterialLines(measured);
  return {
    lines: lines.map((l) => ({
      materialId: l.materialId,
      name: l.materialName,
      uom: l.uom,
      quantity: l.purchaseUnits,
      wastePct: 0,
      purchaseUnits: l.purchaseUnits,
      unitCost: l.unitCost,
      cost: l.cost,
    })),
    note: {
      dielineId: dieline.id,
      number: dieline.number,
      used: problem === null,
      problem,
      redrawnAt: null,
      estimates: estimatesIn(lines.map((l) => ({ ...l, name: l.materialName })), materials),
    },
  };
}

/** For a line whose die line has been deleted: the template's figures stand, and the line says so. */
export const missingDielineSwap =
  (dielineId: string, materials: Record<string, PricedMaterial>): MaterialSwap =>
  (lines) => ({
    lines,
    dieline: {
      dielineId,
      number: '',
      used: false,
      problem: 'Its die line has been deleted.',
      redrawnAt: null,
      estimates: estimatesIn(lines.map((l) => ({ ...l, name: l.materialName })), materials),
    },
  });

/* ------------------------------------------------------------------ *
 * On the wire
 * ------------------------------------------------------------------ */

export const dielineCostSetupSchema = z.object({
  quantity: z.number().int().min(1).max(10_000_000),
  spoilagePct: z.number().min(0).max(1),
  stock: z
    .record(z.string().min(1).max(160), z.object({ materialId: z.uuid(), setupUnits: z.number().min(0).max(10_000).optional() }))
    .refine((v) => Object.keys(v).length <= 60, 'Too many layers'),
  parts: z
    .array(
      z.object({
        key: z.string().min(1).max(60),
        label: z.string().trim().min(1, 'Say what it is').max(120),
        perBox: z.number().min(0).max(100_000),
        materialId: z.uuid().nullish(),
        leftOut: z.boolean().optional(),
      }),
    )
    .max(40),
  laminated: z.array(z.object({ key: z.string().min(1).max(60), label: z.string().trim().min(1).max(120) })).max(5).optional(),
});
export type DielineCostSetupPayload = z.output<typeof dielineCostSetupSchema>;

/** Everything the material cost of a die line is worked out from. The browser and the API run the same sum on it. */
export interface DielineMaterialCostDto {
  setup: DielineCostSetup;
  /** False until somebody has saved a set-up for this die line. */
  saved: boolean;
  /** Layers whose material was carried over from another die line, for a person to look at. */
  suggested: string[];
  materials: PricedMaterial[];
}
