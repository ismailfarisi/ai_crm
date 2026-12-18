import type { CostingCatalog, Material, ProductTemplate } from '../../types';
import { foilAndDebossOperations, foilAndDebossParameters, foilAndDebossTooling, foilMaterial } from './packaging';
import { HAND_FINISH, LUXURY_PRICING } from './luxury-packaging';
import {
  BOUGHT_IN_AED,
  DEBOSS_BLOCK,
  FOIL_BLOCK,
  FOIL_PRESS,
  HOT_FOIL_GOLD,
  PVA_GLUE,
  QC_PACK,
} from './shared-primitives';

/**
 * A handmade rigid box, covered in PU leather or specialty paper, for short
 * bespoke runs: one presentation box up to a few hundred.
 *
 * Rates are UAE estimates, December 2026: greyboard at AED 8 a square metre,
 * PU leather about 40, specialty wrap 35 and lining 15, a bespoke setup of
 * AED 1,000 an order for runs up to 50, and a van trip for every two cubic
 * metres of boxes. Short runs use more material and labour a piece: 1.5 and
 * 1.8 times for one box, 1.25 for three, back to normal at ten.
 *
 * These are estimates, not supplier quotes. Replace them in Catalog as real
 * prices come in.
 */

/** Priced by the square metre: one unit is 1 m². */
const perSquareMetre = (id: string, name: string, costPerUom: number, wastePct = 0.1): Material => ({
  id,
  sku: id.toUpperCase(),
  name: `${name} (per m²)`,
  uom: 'EACH',
  costPerUom,
  wastePct,
});

const GREYBOARD_3MM = perSquareMetre('greyboard-3mm-m2', 'Greyboard 3 mm', 8);
const PU_LEATHER = perSquareMetre('pu-leather-m2', 'PU leather', 40, 0.15);
const SPECIALTY_PAPER = perSquareMetre('specialty-paper-m2', 'Specialty wrap paper', 35);
const PRINTED_PAPER = perSquareMetre('printed-paper-m2', 'Printed art paper, laminated', 12);
const PAPER_LINING = perSquareMetre('lining-paper-m2', 'Lining paper', 15);
const VELVET_LINING = perSquareMetre('lining-velvet-m2', 'Velvet lining', 40, 0.12);

const XLPE_FOAM: Material = {
  id: 'xlpe-foam-m3',
  sku: 'XLPE-FOAM-M3',
  name: 'XLPE foam (per m³)',
  uom: 'EACH',
  costPerUom: 3000,
  wastePct: 0.2,
};

export const HANDMADE_RIGID_BOX_CATALOG: CostingCatalog = {
  materials: {
    [GREYBOARD_3MM.id]: GREYBOARD_3MM,
    [PU_LEATHER.id]: PU_LEATHER,
    [SPECIALTY_PAPER.id]: SPECIALTY_PAPER,
    [PRINTED_PAPER.id]: PRINTED_PAPER,
    [PAPER_LINING.id]: PAPER_LINING,
    [VELVET_LINING.id]: VELVET_LINING,
    [XLPE_FOAM.id]: XLPE_FOAM,
    [PVA_GLUE.id]: PVA_GLUE,
    [HOT_FOIL_GOLD.id]: HOT_FOIL_GOLD,
    [BOUGHT_IN_AED.id]: BOUGHT_IN_AED,
  },
  workCenters: {
    [FOIL_PRESS.id]: FOIL_PRESS,
    [HAND_FINISH.id]: HAND_FINISH,
    [QC_PACK.id]: QC_PACK,
  },
  tooling: {
    'bespoke-setup': {
      id: 'bespoke-setup',
      name: 'Bespoke setup: pattern, cutting and first-off',
      cost: 1000,
      amortize: true,
      reusable: false,
    },
    'sample-handmade': { id: 'sample-handmade', name: 'Pre-production sample', cost: 400, amortize: true, reusable: false },
    [FOIL_BLOCK.id]: FOIL_BLOCK,
    [DEBOSS_BLOCK.id]: DEBOSS_BLOCK,
  },
};

export const HANDMADE_RIGID_BOX_TEMPLATE: ProductTemplate = {
  id: 'handmade-rigid-box',
  version: 1,
  name: 'Handmade rigid box — PU leather or specialty paper',
  description:
    'Greyboard box with a hinged or lift-off lid, covered by hand in PU leather or specialty paper, lined, with a closure, an insert, foil or deboss, a shipping carton and delivery. Small runs cost more a piece.',
  currency: 'AED',
  blankPreview: null,

  parameters: [
    { key: 'length_mm', label: 'Outside length', type: 'NUMBER', unit: 'mm', defaultValue: 300, min: 50, max: 1200 },
    { key: 'width_mm', label: 'Outside width', type: 'NUMBER', unit: 'mm', defaultValue: 220, min: 50, max: 900 },
    { key: 'height_mm', label: 'Outside height', type: 'NUMBER', unit: 'mm', defaultValue: 80, min: 20, max: 600 },
    {
      key: 'covering',
      label: 'Covering',
      type: 'ENUM',
      options: ['PU leather', 'specialty paper', 'printed paper'],
      defaultValue: 'PU leather',
    },
    { key: 'lining', label: 'Lining', type: 'ENUM', options: ['none', 'paper', 'velvet'], defaultValue: 'paper' },
    {
      key: 'closure',
      label: 'Closure',
      type: 'ENUM',
      options: ['none', 'magnetic', 'push lock'],
      defaultValue: 'magnetic',
    },
    {
      key: 'insert',
      label: 'Insert',
      type: 'ENUM',
      options: ['none', 'board', 'foam'],
      defaultValue: 'board',
      help: 'Foam is XLPE, a plastic. Board fitments avoid it.',
    },
    { key: 'insert_depth_mm', label: 'Insert depth', type: 'NUMBER', unit: 'mm', defaultValue: 40, min: 5, max: 300 },
    ...foilAndDebossParameters({ foil: 60, deboss: 80 }),
    { key: 'carton', label: 'Shipping carton per box', type: 'BOOLEAN', defaultValue: true },
    { key: 'delivery', label: 'Deliver in the UAE', type: 'BOOLEAN', defaultValue: true },
  ],

  derived: [
    // Short bespoke runs waste more material and take longer a piece.
    {
      key: 'material_factor',
      label: 'Small-run material factor',
      formula: 'quantity <= 1 ? 1.5 : (quantity <= 3 ? 1.25 : (quantity < 10 ? 1.1 : 1))',
    },
    {
      key: 'labour_factor',
      label: 'Small-run labour factor',
      formula: 'quantity <= 1 ? 1.8 : (quantity <= 3 ? 1.25 : (quantity < 10 ? 1.1 : 1))',
    },
    { key: 'l_m', unit: 'm', formula: 'length_mm / 1000' },
    { key: 'w_m', unit: 'm', formula: 'width_mm / 1000' },
    { key: 'h_m', unit: 'm', formula: 'height_mm / 1000' },
    { key: 'outer_m2', label: 'Outside surface', unit: 'm²', formula: '2 * (l_m * w_m + l_m * h_m + w_m * h_m)' },
    // Base, lid and walls: about 1.3 times the outside, for the doubled lid.
    { key: 'board_m2', unit: 'm²', formula: 'outer_m2 * 1.3' },
    // The covering turns in 20 mm at every edge.
    { key: 'cover_m2', unit: 'm²', formula: 'outer_m2 * 1.25' },
    { key: 'lining_m2', unit: 'm²', formula: 'outer_m2 * 0.9' },
    { key: 'outer_m3', label: 'Box volume', unit: 'm³', formula: 'l_m * w_m * h_m' },
    { key: 'insert_m3', unit: 'm³', formula: 'l_m * w_m * min(insert_depth_mm, height_mm) / 1000' },
    { key: 'leather', formula: "covering == 'PU leather' ? 1 : 0" },
  ],

  materials: [
    {
      key: 'board',
      label: 'Greyboard 3 mm',
      materialId: GREYBOARD_3MM.id,
      mode: 'PER_UNIT',
      quantityFormula: 'board_m2 * material_factor',
    },
    {
      key: 'cover_pu',
      label: 'PU leather covering',
      materialId: PU_LEATHER.id,
      mode: 'PER_UNIT',
      condition: "covering == 'PU leather'",
      quantityFormula: 'cover_m2 * material_factor',
    },
    {
      key: 'cover_specialty',
      label: 'Specialty paper covering',
      materialId: SPECIALTY_PAPER.id,
      mode: 'PER_UNIT',
      condition: "covering == 'specialty paper'",
      quantityFormula: 'cover_m2 * material_factor',
    },
    {
      key: 'cover_printed',
      label: 'Printed paper covering',
      materialId: PRINTED_PAPER.id,
      mode: 'PER_UNIT',
      condition: "covering == 'printed paper'",
      quantityFormula: 'cover_m2 * material_factor',
    },
    {
      key: 'lining_paper',
      label: 'Paper lining',
      materialId: PAPER_LINING.id,
      mode: 'PER_UNIT',
      condition: "lining == 'paper'",
      quantityFormula: 'lining_m2 * material_factor',
    },
    {
      key: 'lining_velvet',
      label: 'Velvet lining',
      materialId: VELVET_LINING.id,
      mode: 'PER_UNIT',
      condition: "lining == 'velvet'",
      quantityFormula: 'lining_m2 * material_factor',
    },
    {
      key: 'glue',
      label: 'Adhesive',
      materialId: PVA_GLUE.id,
      mode: 'PER_UNIT',
      quantityFormula: '(cover_m2 + lining_m2) * 0.04',
    },
    {
      key: 'closure_magnet',
      label: 'Magnetic closure',
      materialId: BOUGHT_IN_AED.id,
      mode: 'PER_UNIT',
      condition: "closure == 'magnetic'",
      quantityFormula: '6',
    },
    {
      key: 'closure_lock',
      label: 'Push lock',
      materialId: BOUGHT_IN_AED.id,
      mode: 'PER_UNIT',
      condition: "closure == 'push lock'",
      quantityFormula: '15',
    },
    {
      key: 'insert_board',
      label: 'Board fitments',
      materialId: BOUGHT_IN_AED.id,
      mode: 'PER_UNIT',
      condition: "insert == 'board'",
      // AED 10 for a box about 300 × 220, more for bigger ones.
      quantityFormula: 'max(6, 150 * l_m * w_m)',
    },
    {
      key: 'insert_foam',
      label: 'XLPE foam insert',
      materialId: XLPE_FOAM.id,
      mode: 'PER_UNIT',
      condition: "insert == 'foam'",
      quantityFormula: 'insert_m3 * material_factor',
    },
    foilMaterial(),
    {
      key: 'carton',
      label: 'Shipping carton',
      materialId: BOUGHT_IN_AED.id,
      mode: 'PER_UNIT',
      condition: 'carton',
      // AED 8 for a small box, about AED 45 for a 600 × 400 × 300 one.
      quantityFormula: 'max(8, 24 * outer_m2)',
    },
    {
      key: 'delivery',
      label: 'UAE delivery',
      materialId: BOUGHT_IN_AED.id,
      mode: 'FIXED',
      condition: 'delivery',
      // AED 150 a van trip; a van takes about two cubic metres of boxes.
      quantityFormula: '150 * max(1, ceil(quantity * outer_m3 * 1.3 / 2))',
    },
  ],

  operations: [
    ...foilAndDebossOperations(10, 'cover-prep'),
    {
      key: 'make_up',
      label: 'Cut, build and cover by hand',
      workCenterId: HAND_FINISH.id,
      sequence: 20,
      // 20 minutes for the board work, plus covering time by area; leather is slower.
      runMinutesFormula: 'quantity * labour_factor * (20 + 60 * outer_m2 * (1 + 0.5 * leather))',
    },
    {
      key: 'line_fit',
      label: 'Line, fit closure and insert',
      workCenterId: HAND_FINISH.id,
      sequence: 30,
      condition: "lining != 'none' || closure != 'none' || insert != 'none'",
      runMinutesFormula:
        "quantity * labour_factor * ((lining != 'none' ? 6 : 0) + (closure != 'none' ? 4 : 0) + (insert != 'none' ? 5 : 0))",
    },
    {
      key: 'qc_pack',
      label: 'QC and pack',
      workCenterId: QC_PACK.id,
      sequence: 40,
      runMinutesFormula: 'quantity * 6',
    },
  ],

  tooling: [
    { key: 'setup', label: 'Bespoke setup', toolingId: 'bespoke-setup', condition: 'quantity <= 50' },
    { key: 'sample', label: 'Pre-production sample', toolingId: 'sample-handmade', condition: 'quantity > 50' },
    ...foilAndDebossTooling(),
  ],

  pricing: { ...LUXURY_PRICING, roundUnitPriceTo: 5 },
};
