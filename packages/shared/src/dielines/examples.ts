import type { DielineSpec } from './spec';

/**
 * One worked box of every kind, all invented. They start a new die line when
 * there is no request to read, and the tests draw every one of them.
 */
export interface DielineExample {
  key: string;
  label: string;
  spec: DielineSpec;
}

const side = (i: number) => ({
  id: `side${i + 1}`,
  joined_to: 'base',
  joined_edge: i,
  shape: 'triangle' as const,
  width_mm: 80,
  height_mm: 90,
  // Four slopes 90 mm long over an 80 mm base meet in a point at this angle.
  fold_degrees: 180 - (Math.acos(40 / 90) * 180) / Math.PI,
});

export const DIELINE_EXAMPLES: DielineExample[] = [
  {
    key: 'magnetic',
    label: 'Magnetic book box',
    spec: { title: 'Magnetic gift box', style: 'rigid_magnetic', length_mm: 300, width_mm: 220, height_mm: 80, sizes_are: 'inside', covering: 'pu_leather' },
  },
  {
    key: 'lid-and-base',
    label: 'Lid and base box',
    spec: {
      title: 'Lid and base gift box',
      style: 'rigid_lid_and_base',
      length_mm: 200,
      width_mm: 150,
      height_mm: 60,
      sizes_are: 'inside',
      covering: 'pu_leather',
      insert: { kind: 'dividers', rows: 2, columns: 3 },
    },
  },
  {
    key: 'lid-base-ring',
    label: 'Lid and base with an inner ring',
    spec: {
      title: 'Gift box with an inner ring',
      style: 'rigid_shoulder',
      length_mm: 200,
      width_mm: 150,
      height_mm: 60,
      sizes_are: 'inside',
      covering: 'printed_paper',
      reveal_mm: 5,
    },
  },
  {
    key: 'lantern-window',
    label: 'Lid with a lantern window',
    spec: {
      title: 'Lantern window box',
      style: 'rigid_lid_and_base',
      length_mm: 240,
      width_mm: 180,
      height_mm: 60,
      sizes_are: 'inside',
      covering: 'printed_paper',
      cutouts: [{ on: 'lid', shape: 'pointed_arch', width_mm: 70, height_mm: 110, label: 'Window' }],
    },
  },
  {
    key: 'fort',
    label: 'Fort with towers and a gate',
    spec: {
      title: 'Fort box with four towers',
      style: 'rigid_lid_and_base',
      length_mm: 260,
      width_mm: 160,
      height_mm: 70,
      sizes_are: 'inside',
      covering: 'printed_paper',
      wall_edge: { profile: 'battlement', depth_mm: 8, pitch_mm: 16 },
      insert: { kind: 'dividers', rows: 2, columns: 4 },
      loose_parts: [
        {
          kind: 'tube',
          name: 'Tower',
          per_box: 4,
          shape: 'octagon',
          width_mm: 36,
          height_mm: 95,
          edge: { profile: 'battlement', depth_mm: 6, pitch_mm: 14 },
          covered: true,
          holes: [{ shape: 'arch', width_mm: 7, height_mm: 12, from_centre_y_mm: 15 }],
        },
        { kind: 'plate', name: 'Gate', per_box: 1, shape: 'pointed_arch', width_mm: 40, height_mm: 50, covered: true },
      ],
    },
  },
  {
    key: 'oval',
    label: 'Oval shoulder box',
    spec: {
      title: 'Oval box with an inner collar',
      style: 'rigid_shoulder',
      footprint: 'oval',
      length_mm: 240,
      width_mm: 150,
      height_mm: 60,
      sizes_are: 'inside',
      covering: 'pu_leather',
      insert: {
        kind: 'foam',
        thickness_mm: 25,
        pockets: [
          { shape: 'round', width_mm: 50, height_mm: 50, from_centre_x_mm: -62, label: 'Left cup' },
          { shape: 'rounded_rectangle', corner_radius_mm: 8, width_mm: 50, height_mm: 80, label: 'Middle' },
          { shape: 'round', width_mm: 50, height_mm: 50, from_centre_x_mm: 62, label: 'Right cup' },
        ],
      },
    },
  },
  {
    key: 'round',
    label: 'Round box with a neck',
    spec: { title: 'Round perfume box', style: 'rigid_shoulder', footprint: 'round', length_mm: 90, width_mm: 90, height_mm: 130, sizes_are: 'outside', board_thickness_mm: 1.5, covering: 'printed_paper', reveal_mm: 8 },
  },
  {
    key: 'heart',
    label: 'Heart box',
    spec: { title: 'Heart box', style: 'rigid_lid_and_base', footprint: 'heart', length_mm: 220, width_mm: 200, height_mm: 70, sizes_are: 'inside', covering: 'printed_paper' },
  },
  {
    key: 'star',
    label: 'Star box',
    spec: { title: 'Star box', style: 'rigid_lid_and_base', footprint: 'star', length_mm: 220, width_mm: 220, height_mm: 60, sizes_are: 'inside', covering: 'printed_paper' },
  },
  {
    key: 'octagon',
    label: 'Eight-sided box',
    spec: { title: 'Eight-sided box', style: 'rigid_lid_and_base', footprint: 'octagon', length_mm: 200, width_mm: 200, height_mm: 60, sizes_are: 'inside', covering: 'printed_paper' },
  },
  {
    key: 'house',
    label: 'Box with a free outline',
    spec: {
      title: 'House-shaped box',
      style: 'rigid_lid_and_base',
      footprint: 'polygon',
      footprint_outline: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 60 },
        { x: 50, y: 100 },
        { x: 0, y: 60 },
      ],
      length_mm: 180,
      width_mm: 200,
      height_mm: 50,
      sizes_are: 'inside',
      covering: 'printed_paper',
    },
  },
  {
    key: 'drawer',
    label: 'Drawer box',
    spec: { title: 'Drawer box', style: 'rigid_drawer', length_mm: 170, width_mm: 100, height_mm: 60, sizes_are: 'inside', covering: 'pu_leather', pull: 'ribbon' },
  },
  {
    key: 'fold-flat',
    label: 'Fold-flat magnetic box',
    spec: { title: 'Fold-flat gift box', style: 'rigid_collapsible', length_mm: 280, width_mm: 200, height_mm: 90, sizes_are: 'inside', covering: 'printed_paper' },
  },
  {
    key: 'hinged',
    label: 'Hinged-lid case',
    spec: {
      title: 'Hinged case with a covered insert',
      style: 'rigid_hinged',
      length_mm: 180,
      width_mm: 120,
      height_mm: 70,
      sizes_are: 'inside',
      covering: 'pu_leather',
      lining: 'fabric',
      lining_covers: 'all',
      insert: { kind: 'foam', thickness_mm: 25, covered_in: 'fabric', pockets: [{ shape: 'round', width_mm: 60, height_mm: 60, label: 'Watch' }] },
    },
  },
  {
    key: 'tuck',
    label: 'Tuck end carton',
    spec: {
      title: 'Carton with a window',
      style: 'tuck_end',
      length_mm: 80,
      width_mm: 40,
      height_mm: 120,
      sizes_are: 'inside',
      cutouts: [{ on: 'front', shape: 'oval', width_mm: 40, height_mm: 60 }],
    },
  },
  { key: 'sleeve', label: 'Open sleeve', spec: { title: 'Printed sleeve', style: 'sleeve', length_mm: 180, width_mm: 120, height_mm: 40, sizes_are: 'inside' } },
  {
    key: 'hexagon-tray',
    label: 'Six-sided folding tray and lid',
    spec: { title: 'Six-sided sweets tray', style: 'folding_tray', footprint: 'hexagon', length_mm: 160, width_mm: 140, height_mm: 40, sizes_are: 'inside', with_lid: true },
  },
  { key: 'mailer', label: 'Corrugated mailer', spec: { title: 'Postal mailer', style: 'mailer', length_mm: 250, width_mm: 180, height_mm: 70, sizes_are: 'inside' } },
  { key: 'carton', label: 'Shipping carton', spec: { title: 'Shipping carton', style: 'shipping_carton', length_mm: 300, width_mm: 100, height_mm: 200, sizes_are: 'inside' } },
  { key: 'card', label: 'Folded card', spec: { title: 'Thank-you card', style: 'folded_card', width_mm: 105, height_mm: 148, fold: 'side' } },
  { key: 'bag', label: 'Paper bag', spec: { title: 'Paper bag', style: 'paper_bag', length_mm: 250, width_mm: 100, height_mm: 320 } },
  {
    key: 'pyramid',
    label: 'Pyramid, folded from one piece',
    spec: {
      title: 'Pyramid favour box',
      style: 'custom_fold',
      length_mm: 80,
      width_mm: 80,
      height_mm: 80.62,
      panels: [{ id: 'base', shape: 'rectangle', width_mm: 80, height_mm: 80 }, ...[0, 1, 2, 3].map(side)],
      panels_meet: [
        { panel_a: 'side1', edge_a: 1, panel_b: 'side4', edge_b: 2 },
        { panel_a: 'side2', edge_a: 1, panel_b: 'side1', edge_b: 2 },
        { panel_a: 'side3', edge_a: 1, panel_b: 'side2', edge_b: 2 },
        { panel_a: 'side4', edge_a: 1, panel_b: 'side3', edge_b: 2 },
      ],
    },
  },
];
