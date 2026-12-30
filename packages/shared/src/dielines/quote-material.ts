import { z } from 'zod';
import type { ExprValue } from '../costing/expression';
import type { MaterialSwap } from '../costing/engine';
import type { QuickCostDieline } from '../costing/quick';
import type { DielineCostNote, Material, MaterialCostLine } from '../costing/types';
import { buildDieline } from './build';
import { dielineSpecFromCosting } from './from-costing';
import { costDielineMaterials, costSetupFor, stockNeeds, type DielineCostSetup, type DielineMaterialCost, type PricedMaterial } from './material-cost';
import type { DielineSpec } from './spec';
import type { DielineDrawing, DielinePartGroup } from './types';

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
type TemplateLayers = { cut: Record<string, DielinePartGroup>; counted?: Record<string, string> };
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
      lining_paper: 'covering',
      lining_velvet: 'covering',
      insert_board: 'insert',
      insert_foam: 'insert',
    },
    counted: { glue: 'glue', closure_magnet: 'magnets' },
  },
  'rigid-cylinder': {
    cut: { tube: 'board', collar_tube: 'board', discs: 'board', body_wrap: 'covering', lid_wrap: 'covering', disc_wrap: 'covering', collar_wrap: 'covering', eva: 'insert' },
    counted: { glue: 'glue', ribbon: 'ribbon' },
  },
  'eflute-mailer': { cut: { board: 'carton', liner: 'carton' } },
  'rsc-carton': { cut: { board_single: 'carton', board_double: 'carton' } },
  'folded-card': { cut: { card: 'carton' } },
  'paper-bag': { cut: { kraft_sheet: 'carton', art_sheet: 'carton' } },
};

/** Whether lines of this template can take their material from a die line. */
export const templateTakesDieline = (templateKey: string): boolean => templateKey in TEMPLATE_LAYERS;

/** The saved description with the sizes a quote line was priced with, so a changed line is drawn again. */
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
  return { spec: next, changed };
}

const sheetStock = (m: PricedMaterial | undefined): boolean =>
  Boolean(m && ((m.uom === 'SHEET' && m.sheetWidthMm && m.sheetHeightMm) || (m.uom === 'METRE' && m.sheetWidthMm)));

/** Layers with nothing chosen take the sheet or roll the template already buys for that layer. */
function withTemplateStock(
  drawing: DielineDrawing,
  setup: DielineCostSetup,
  layers: TemplateLayers,
  lines: { key: string; materialId: string }[],
  materials: Record<string, PricedMaterial>,
): DielineCostSetup {
  const stock = { ...setup.stock };
  const given = new Set<DielinePartGroup>();
  for (const need of stockNeeds(drawing)) {
    // Only a group's first layer: the second one is a lining, not more of the same.
    if (given.has(need.group)) continue;
    given.add(need.group);
    if (stock[need.key]) continue;
    const line = lines.find((l) => layers.cut[l.key] === need.group && sheetStock(materials[l.materialId]));
    if (line) stock[need.key] = { materialId: line.materialId };
  }
  return { ...setup, stock };
}

/** The set-up a die line drawn from a template line starts with: its quantity, and the stock the template buys. */
export function costSetupFromTemplate(
  templateKey: string,
  spec: DielineSpec,
  quantity: number,
  lines: { key: string; materialId: string }[],
  materials: Record<string, PricedMaterial>,
): DielineCostSetup | null {
  const layers = TEMPLATE_LAYERS[templateKey];
  const drawing = buildDieline(spec);
  if (!layers || !drawing.parts.length) return null;
  return withTemplateStock(drawing, { ...costSetupFor(spec, drawing), quantity }, layers, lines, materials);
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

    if (!layers || !at || !drawing) return keep('This template has no box a die line can measure.');
    if (!drawing.ok) return keep(`${at.changed ? 'The box cannot be made at the size of this line' : 'The die line has a check to fix'}: ${firstProblem(drawing)}`);
    const groups = new Set(drawing.parts.map((p) => p.group));
    const body = (['board', 'carton'] as const).filter((g) => groups.has(g));
    if (!body.length || !body.every((g) => Object.values(layers.cut).includes(g))) return keep('The die line is a different kind of box from this line.');

    const setup = withTemplateStock(drawing, costSetupFor(at.spec, drawing, dieline.costSetup), layers, lines, materials);
    // A counted part nobody has put a material to keeps the template's own figure for it.
    const estimatedByTemplate = new Set(
      Object.entries(layers.counted ?? {}).flatMap(([key, part]) => (lines.some((l) => l.key === key) ? [part] : [])),
    );
    const parts = setup.parts.filter((p) => p.leftOut || p.materialId || !estimatedByTemplate.has(p.key));
    const measured = costDielineMaterials(drawing, { ...setup, quantity, parts }, materials);
    const gap = measured.lines.find((l) => l.problem);
    if (gap) return keep(`${gap.label}: ${gap.problem}`);

    const taken = new Set(parts.map((p) => p.key));
    const kept = lines.filter((l) => {
      const group = layers.cut[l.key];
      if (group) return !groups.has(group);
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
