import { z } from 'zod';
import { DIELINE_BOARDS, DIELINE_COVERINGS, DIELINE_LININGS } from './materials';
import { DIELINE_SHAPES, EDGE_PROFILES } from './shapes';

/**
 * A box, described in words and numbers rather than coordinates.
 *
 * This is the whole of what the AI produces. It never gives a coordinate of
 * the drawing: `buildDieline` turns the description into lines, folds it up,
 * measures it and refuses it when it does not work.
 *
 * Variety comes from combining a few things freely: how the box is built, the
 * shape of its floor, cut-outs, a decorated edge, an insert, loose parts, and,
 * when no style fits, a folding blank composed panel by panel.
 */

export const DIELINE_STYLES = [
  'tuck_end',
  'sleeve',
  'folding_tray',
  'mailer',
  'shipping_carton',
  'folded_card',
  'paper_bag',
  'rigid_lid_and_base',
  'rigid_shoulder',
  'rigid_magnetic',
  'rigid_collapsible',
  'rigid_hinged',
  'rigid_drawer',
  'custom_fold',
  'parts_only',
] as const;
export type DielineStyle = (typeof DIELINE_STYLES)[number];

export const DIELINE_STYLE_LABELS: Record<DielineStyle, string> = {
  tuck_end: 'Tuck end carton',
  sleeve: 'Open sleeve',
  folding_tray: 'Folding tray',
  mailer: 'Corrugated mailer',
  shipping_carton: 'Shipping carton',
  folded_card: 'Folded card',
  paper_bag: 'Paper bag',
  rigid_lid_and_base: 'Rigid lid and base box',
  rigid_shoulder: 'Rigid shoulder box',
  rigid_magnetic: 'Rigid magnetic book box',
  rigid_collapsible: 'Fold-flat magnetic box',
  rigid_hinged: 'Rigid hinged-lid box',
  rigid_drawer: 'Rigid drawer box',
  custom_fold: 'Custom folding shape',
  parts_only: 'Loose parts',
};

/** Styles whose floor can be any shape; the rest are rectangular by nature. */
export const SHAPED_STYLES: DielineStyle[] = ['folding_tray', 'rigid_lid_and_base', 'rigid_shoulder', 'rigid_hinged'];

export const CUTOUT_PLACES = ['lid', 'front', 'back', 'left', 'right', 'base'] as const;
export type CutoutPlace = (typeof CUTOUT_PLACES)[number];

export const PANEL_SHAPES = ['rectangle', 'tapered', 'triangle', 'rounded', 'half_round', 'hexagon', 'octagon'] as const;

const mm = z.number().positive().max(3000);
const optMm = mm.nullish();
const text = (max: number) => z.string().trim().min(1).max(max);

const outlinePointSchema = z.object({
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
  bow: z.number().min(-1).max(1).nullish(),
});

const shapeFields = {
  shape: z.enum(DIELINE_SHAPES),
  corner_radius_mm: z.number().min(0).max(500).nullish(),
  outline: z.array(outlinePointSchema).max(60).nullish(),
};

const cutoutSchema = z.object({
  on: z.enum(CUTOUT_PLACES),
  ...shapeFields,
  width_mm: mm,
  height_mm: mm,
  from_centre_x_mm: z.number().min(-1500).max(1500).nullish(),
  from_centre_y_mm: z.number().min(-1500).max(1500).nullish(),
  label: z.string().max(80).nullish(),
});
export type DielineCutout = z.infer<typeof cutoutSchema>;

const pocketSchema = z.object({
  ...shapeFields,
  width_mm: mm,
  height_mm: mm,
  from_centre_x_mm: z.number().min(-1500).max(1500).nullish(),
  from_centre_y_mm: z.number().min(-1500).max(1500).nullish(),
  label: z.string().max(80).nullish(),
});
export type DielinePocket = z.infer<typeof pocketSchema>;

const edgeSchema = z.object({
  profile: z.enum(EDGE_PROFILES),
  depth_mm: optMm,
  pitch_mm: optMm,
});

const loosePartSchema = z.object({
  kind: z.enum(['plate', 'tube', 'strip']),
  name: text(80),
  per_box: z.number().int().min(1).max(100).nullish(),
  ...shapeFields,
  width_mm: mm,
  /** Plates: the other side of the plate. Tubes and strips: how tall it stands. */
  height_mm: mm,
  /** Tubes: the other side of the tube's floor plan. */
  depth_mm: optMm,
  edge: edgeSchema.nullish(),
  covered: z.boolean().nullish(),
  holes: z.array(pocketSchema).max(20).nullish(),
});
export type DielineLoosePart = z.infer<typeof loosePartSchema>;

const panelSchema = z.object({
  id: text(30),
  label: z.string().max(60).nullish(),
  /** The panel it is joined to; null for the first one. */
  joined_to: z.string().max(30).nullish(),
  /** Which edge of that panel, counted anticlockwise from 0 at the bottom. */
  joined_edge: z.number().int().min(0).max(7).nullish(),
  shape: z.enum(PANEL_SHAPES),
  width_mm: mm,
  height_mm: mm,
  taper_mm: z.number().min(0).max(1500).nullish(),
  /** Shift along the joined edge from its middle; positive is to the right looking outwards. */
  shift_mm: z.number().min(-1500).max(1500).nullish(),
  fold_degrees: z.number().min(0).max(180).nullish(),
  /** The panel this one is glued under, if it is a glue flap. */
  glued_to: z.string().max(30).nullish(),
});
export type DielinePanelSpec = z.infer<typeof panelSchema>;

const meetSchema = z.object({
  panel_a: text(30),
  edge_a: z.number().int().min(0).max(7),
  panel_b: text(30),
  edge_b: z.number().int().min(0).max(7),
});

export const dielineSpecSchema = z.object({
  title: text(120),
  style: z.enum(DIELINE_STYLES),
  /** Floor of the box: length is the longer side, or left to right as it is opened. */
  length_mm: optMm,
  width_mm: optMm,
  height_mm: optMm,
  sizes_are: z.enum(['inside', 'outside']).nullish(),
  footprint: z.enum(DIELINE_SHAPES).nullish(),
  footprint_corner_radius_mm: z.number().min(0).max(500).nullish(),
  footprint_outline: z.array(outlinePointSchema).max(60).nullish(),
  board: z.enum(DIELINE_BOARDS).nullish(),
  board_thickness_mm: z.number().positive().max(100).nullish(),
  covering: z.enum(DIELINE_COVERINGS).nullish(),
  covering_thickness_mm: z.number().min(0).max(5).nullish(),
  turn_in_mm: z.number().min(5).max(60).nullish(),
  /** What the inside is lined with. Left out, a wrapped box still gets a paper on its floor. */
  lining: z.enum(DIELINE_LININGS).nullish(),
  /** Whether the lining goes up the walls and into the lid, or only covers the floor. */
  lining_covers: z.enum(['floor', 'all']).nullish(),
  lid_height_mm: optMm,
  /** Shoulder boxes: the band of inner collar left showing when closed. */
  reveal_mm: z.number().min(0).max(100).nullish(),
  tuck: z.enum(['reverse', 'straight']).nullish(),
  /** Trays: also draw a matching lid. */
  with_lid: z.boolean().nullish(),
  fold: z.enum(['side', 'top', 'none']).nullish(),
  /** Hinged lids: magnets in the front walls, or nothing. */
  closure: z.enum(['magnets', 'none']).nullish(),
  /** Hinged lids: an inner collar that the lid closes over. */
  collar: z.boolean().nullish(),
  /** Drawers: how it is pulled out. */
  pull: z.enum(['ribbon', 'thumb_notch', 'none']).nullish(),
  wall_edge: edgeSchema.nullish(),
  cutouts: z.array(cutoutSchema).max(20).nullish(),
  insert: z
    .object({
      kind: z.enum(['none', 'foam', 'board', 'dividers']),
      thickness_mm: optMm,
      rows: z.number().int().min(1).max(12).nullish(),
      columns: z.number().int().min(1).max(12).nullish(),
      pockets: z.array(pocketSchema).max(60).nullish(),
      /** Foam and board inserts: what they are covered in. */
      covered_in: z.enum(DIELINE_LININGS).nullish(),
    })
    .nullish(),
  loose_parts: z.array(loosePartSchema).max(20).nullish(),
  panels: z.array(panelSchema).max(40).nullish(),
  panels_meet: z.array(meetSchema).max(40).nullish(),
});
export type DielineSpec = z.infer<typeof dielineSpecSchema>;

export const dielineReadingSchema = z.object({
  spec: dielineSpecSchema,
  /** Things the request asks for that the description has no place for. */
  not_covered: z.array(z.string().trim().min(1).max(240)).max(20),
});
export type DielineReading = z.infer<typeof dielineReadingSchema>;
