import type {
  CostingCatalog,
  Material,
  ProductTemplate,
  TemplateMaterial,
  TemplateParameter,
  WorkCenter,
} from '../../types';
import {
  RIGID_BOX_STARTER_CATALOG,
  RSC_CARTON_CATALOG,
  foilAndDebossOperations,
  foilAndDebossParameters,
  foilAndDebossTooling,
  foilMaterial,
} from './packaging';
import {
  BOUGHT_IN_AED,
  DEBOSS_BLOCK,
  DIE_CUTTER,
  FOIL_BLOCK,
  FOIL_PRESS,
  HOT_FOIL_GOLD,
  PVA_GLUE,
  QC_PACK,
} from './shared-primitives';

/**
 * Luxury retail packaging: a rigid collared cylinder, a printed E-flute
 * mailer with a cradle, and a folded insert card. Modelled on a cosmetics
 * launch kit (a 30 ml dropper bottle in a cylinder, shipped in a mailer with
 * a brand card).
 *
 * Rates are AED estimates for UAE-made, hand-finished work, December 2026,
 * priced at a 45% margin, usual for short-run luxury packaging. They are not
 * supplier quotes, so replace them in Catalog > Materials, Work centres and
 * Tooling as real prices come in.
 *
 * Each template can also be bought in: set "Made by" to "buy from factory",
 * enter the factory's unit price and the freight and duty for the order, and
 * the in-house materials and routing drop out. Overhead and margin still go
 * on top, and receiving inspection is still charged.
 */

/* ------------------------------------------------------------------ *
 * Bought-in option, shared by all three
 * ------------------------------------------------------------------ */

const SOURCE_PARAMETERS: TemplateParameter[] = [
  {
    key: 'source',
    label: 'Made by',
    type: 'ENUM',
    options: ['make in-house', 'buy from factory'],
    defaultValue: 'make in-house',
    internal: true,
    help: 'Buying from a factory replaces the in-house materials and routing with the supplier price.',
  },
  {
    key: 'supplier_unit_price',
    label: 'Factory unit price',
    type: 'NUMBER',
    unit: 'AED',
    defaultValue: 0,
    min: 0,
    max: 100000,
    help: 'What the factory charges you for one piece, landed at their door.',
    internal: true,
  },
  {
    key: 'freight_per_order',
    label: 'Freight and duty for the order',
    type: 'NUMBER',
    unit: 'AED',
    defaultValue: 0,
    min: 0,
    max: 10000000,
    help: 'Shipping, customs and clearing for the whole order, not per piece.',
    internal: true,
  },
];

const SOURCE_MATERIALS: TemplateMaterial[] = [
  {
    key: 'bought_in',
    label: 'Factory price',
    materialId: BOUGHT_IN_AED.id,
    mode: 'PER_UNIT',
    condition: 'make == 0',
    quantityFormula: 'supplier_unit_price',
  },
  {
    key: 'freight',
    label: 'Freight and duty',
    materialId: BOUGHT_IN_AED.id,
    mode: 'FIXED',
    condition: 'make == 0 && freight_per_order > 0',
    quantityFormula: 'freight_per_order',
  },
];

const MAKE = { key: 'make', label: 'Made in-house (1) or bought (0)', formula: "source == 'make in-house' ? 1 : 0" };
const COLOURS = { key: 'colours', formula: "print == '4 colour' ? 4 : (print == '1 colour' ? 1 : 0)" };
const PRINT_PARAMETER: TemplateParameter = {
  key: 'print',
  label: 'Print',
  type: 'ENUM',
  options: ['none', '1 colour', '4 colour'],
  defaultValue: '1 colour',
};

/* ------------------------------------------------------------------ *
 * Primitives
 * ------------------------------------------------------------------ */

const PRESS_OFFSET = RIGID_BOX_STARTER_CATALOG.workCenters['press-offset'];
const ASSEMBLY = RIGID_BOX_STARTER_CATALOG.workCenters.assembly;
const GREYBOARD = RIGID_BOX_STARTER_CATALOG.materials['greyboard-2mm'];
const RIBBON = RIGID_BOX_STARTER_CATALOG.materials['ribbon-25mm'];
const FLEXO_INK = RSC_CARTON_CATALOG.materials['ink-flexo'];

const UNCOATED_IVORY_140: Material = {
  id: 'paper-ivory-140',
  sku: 'PAP-IVORY-140-720X1020',
  name: 'Uncoated ivory paper 140gsm',
  uom: 'SHEET',
  // Specialty uncoated paper, UAE stockist price for a 72 × 102 sheet.
  costPerUom: 3.2,
  sheetWidthMm: 720,
  sheetHeightMm: 1020,
  grain: 'LENGTH',
  wastePct: 0.05,
};

const METALLIC_GOLD_120: Material = {
  id: 'paper-gold-120',
  sku: 'PAP-GOLD-120-700X1000',
  name: 'Antique-gold metallic paper 120gsm',
  uom: 'SHEET',
  costPerUom: 6.5,
  sheetWidthMm: 700,
  sheetHeightMm: 1000,
  grain: 'LENGTH',
  wastePct: 0.06,
};

/** Priced per metre at a 75 mm diameter; a template scales it by diameter. */
const KRAFT_TUBE: Material = {
  id: 'kraft-tube-1.5',
  sku: 'TUBE-KRAFT-1.5-D75',
  name: 'Wound kraft tube, 1.5 mm wall (per metre at 75 mm diameter)',
  uom: 'METRE',
  // A UAE wound tube runs about AED 22 a metre retail (Dec 2026);
  // a trade price is about a third of that.
  costPerUom: 12,
  wastePct: 0.04,
};

const FLOCKED_EVA: Material = {
  id: 'eva-flocked-30',
  sku: 'EVA-FLOCK-30-1000X2000',
  name: 'Flocked EVA foam 30 mm, ivory',
  uom: 'SHEET',
  costPerUom: 260,
  sheetWidthMm: 1000,
  sheetHeightMm: 2000,
  grain: 'NONE',
  wastePct: 0.05,
};

const EFLUTE_BOARD: Material = {
  id: 'eflute-board',
  sku: 'CORR-E-1100X1600',
  name: 'Corrugated E-flute single face, 1100 × 1600',
  uom: 'SHEET',
  costPerUom: 3.8,
  sheetWidthMm: 1100,
  sheetHeightMm: 1600,
  // A mailer is small and folds both ways; flute direction is not critical.
  grain: 'NONE',
  wastePct: 0.04,
};

const LINER_IVORY_120: Material = {
  id: 'liner-ivory-120',
  sku: 'PAP-IVORY-120-1100X1600',
  name: 'Uncoated ivory liner 120gsm, 1100 × 1600',
  uom: 'SHEET',
  costPerUom: 1.2,
  sheetWidthMm: 1100,
  sheetHeightMm: 1600,
  grain: 'NONE',
  wastePct: 0.05,
};

const FOLDING_BOXBOARD_350: Material = {
  id: 'fbb-350',
  sku: 'FBB-350-720X1020',
  name: 'Folding boxboard 350gsm',
  uom: 'SHEET',
  costPerUom: 1.3,
  sheetWidthMm: 720,
  sheetHeightMm: 1020,
  grain: 'NONE',
  wastePct: 0.04,
};

const PEEL_SEAL_TAPE: Material = {
  id: 'peel-seal-tape',
  sku: 'TAPE-PEELSEAL-20',
  name: 'Peel-and-seal strip 20 mm',
  uom: 'METRE',
  costPerUom: 0.35,
  wastePct: 0.03,
};

const TEAR_TAPE: Material = {
  id: 'tear-tape',
  sku: 'TAPE-TEAR-3',
  name: 'Tear strip tape 3 mm',
  uom: 'METRE',
  costPerUom: 0.08,
  wastePct: 0.03,
};

const WAX_SEAL_STICKER: Material = {
  id: 'wax-seal-27',
  sku: 'WAXSEAL-27',
  name: 'Self-adhesive wax-seal sticker 27 mm',
  uom: 'EACH',
  costPerUom: 0.85,
};

const KRAFT_SLEEVE: Material = {
  id: 'kraft-sleeve',
  sku: 'SLEEVE-KRAFT',
  name: 'Plain kraft transit sleeve',
  uom: 'EACH',
  costPerUom: 0.6,
};

const COTTON_IVORY_400: Material = {
  id: 'cotton-ivory-400',
  sku: 'CARD-COTTON-400-720X1020',
  name: 'Uncoated cotton-blend ivory card 400gsm',
  uom: 'SHEET',
  costPerUom: 12,
  sheetWidthMm: 720,
  sheetHeightMm: 1020,
  grain: 'LENGTH',
  wastePct: 0.05,
};

const TUBE_CUTTER: WorkCenter = {
  id: 'tube-cutter',
  name: 'Tube cutter',
  setupMinutes: 20,
  machineCostPerHour: 45,
  laborCostPerHour: 18,
  scrapPct: 0.02,
  minChargeMinutes: 20,
  dailyCapacityMinutes: 480,
};

const FLUTE_LAMINATOR: WorkCenter = {
  id: 'flute-laminator',
  name: 'Flute laminator',
  setupMinutes: 20,
  machineCostPerHour: 110,
  laborCostPerHour: 25,
  scrapPct: 0.02,
  minChargeMinutes: 20,
  dailyCapacityMinutes: 480,
};

const FLEXO_FLOOD: WorkCenter = {
  id: 'flexo-flood',
  name: 'Flexo flood coater',
  setupMinutes: 30,
  machineCostPerHour: 80,
  laborCostPerHour: 20,
  scrapPct: 0.02,
  minChargeMinutes: 30,
  dailyCapacityMinutes: 480,
};

/**
 * Skilled hand wrapping and fitting in a UAE workshop, with the bench's share
 * of rent and supervision. UAE workshops charge about AED 50 an hour for
 * this work, and subcontracted hand wrapping comes to about AED 24 an hour.
 * AED 45 sits between them, closer to a shop's own rate.
 */
export const HAND_FINISH: WorkCenter = {
  id: 'hand-finish',
  name: 'Hand finishing bench',
  setupMinutes: 0,
  machineCostPerHour: 0,
  laborCostPerHour: 45,
  scrapPct: 0.02,
  minChargeMinutes: 0,
  dailyCapacityMinutes: 480,
};

/**
 * Short-run luxury work made in the UAE is priced at a 45% margin on the
 * selling price. The 5% overhead is a contingency for rejects and price
 * moves. Prices round up to AED 0.25.
 */
export const LUXURY_PRICING: ProductTemplate['pricing'] = {
  method: 'MARGIN',
  rate: 0.45,
  overheadPct: 0.05,
  minCharge: 500,
  roundUnitPriceTo: 0.25,
};

/* ------------------------------------------------------------------ *
 * 1. Rigid collared cylinder
 * ------------------------------------------------------------------ */

export const RIGID_CYLINDER_CATALOG: CostingCatalog = {
  materials: {
    [KRAFT_TUBE.id]: KRAFT_TUBE,
    [GREYBOARD.id]: GREYBOARD,
    [UNCOATED_IVORY_140.id]: UNCOATED_IVORY_140,
    [METALLIC_GOLD_120.id]: METALLIC_GOLD_120,
    [FLOCKED_EVA.id]: FLOCKED_EVA,
    [RIBBON.id]: RIBBON,
    [PVA_GLUE.id]: PVA_GLUE,
    [HOT_FOIL_GOLD.id]: HOT_FOIL_GOLD,
    [BOUGHT_IN_AED.id]: BOUGHT_IN_AED,
  },
  workCenters: {
    'press-offset': PRESS_OFFSET,
    [FOIL_PRESS.id]: FOIL_PRESS,
    [TUBE_CUTTER.id]: TUBE_CUTTER,
    [DIE_CUTTER.id]: DIE_CUTTER,
    [HAND_FINISH.id]: HAND_FINISH,
    [QC_PACK.id]: QC_PACK,
  },
  tooling: {
    'disc-die': { id: 'disc-die', name: 'Round disc cutting die', cost: 380, amortize: true, reusable: true },
    'insert-die': { id: 'insert-die', name: 'Foam insert cutting die', cost: 300, amortize: true, reusable: true },
    'sample-cylinder': {
      id: 'sample-cylinder',
      name: 'Pre-production sample',
      cost: 400,
      amortize: true,
      reusable: false,
    },
    [FOIL_BLOCK.id]: FOIL_BLOCK,
    [DEBOSS_BLOCK.id]: DEBOSS_BLOCK,
  },
};

export const RIGID_CYLINDER_TEMPLATE: ProductTemplate = {
  id: 'rigid-cylinder',
  version: 1,
  name: 'Rigid cylinder — collared tube with lid',
  description:
    'Wound kraft tube with a raised inner collar and a lid, wrapped in printed paper, with optional foil, debossing, a flocked EVA insert and a ribbon pull.',
  currency: 'AED',
  blankPreview: null,

  parameters: [
    { key: 'diameter_mm', label: 'Outside diameter', type: 'NUMBER', unit: 'mm', defaultValue: 72, min: 30, max: 200 },
    { key: 'height_mm', label: 'Closed height', type: 'NUMBER', unit: 'mm', defaultValue: 128, min: 40, max: 400 },
    { key: 'lid_height_mm', label: 'Lid height', type: 'NUMBER', unit: 'mm', defaultValue: 40, min: 15, max: 150 },
    { key: 'collar', label: 'Raised inner collar', type: 'BOOLEAN', defaultValue: true },
    {
      key: 'collar_height_mm',
      label: 'Visible collar',
      type: 'NUMBER',
      unit: 'mm',
      defaultValue: 8,
      min: 2,
      max: 60,
      help: 'How much of the gold collar shows between the body and the lid.',
    },
    { key: 'wall_mm', label: 'Tube wall', type: 'NUMBER', unit: 'mm', defaultValue: 1.5, min: 1, max: 3 },
    PRINT_PARAMETER,
    ...foilAndDebossParameters({ foil: 45, deboss: 60 }),
    {
      key: 'insert',
      label: 'Insert',
      type: 'ENUM',
      options: ['none', 'flocked EVA'],
      defaultValue: 'none',
      help: 'A foam insert with a cavity cut for the product, e.g. a 30 ml dropper bottle.',
    },
    { key: 'ribbon', label: 'Ribbon pull', type: 'BOOLEAN', defaultValue: false },
    ...SOURCE_PARAMETERS,
  ],

  derived: [
    MAKE,
    COLOURS,
    { key: 'has_collar', formula: 'collar ? 1 : 0' },
    { key: 'circ_mm', label: 'Circumference', unit: 'mm', formula: '3.1416 * diameter_mm' },
    {
      key: 'body_tube_mm',
      label: 'Body tube length',
      unit: 'mm',
      formula: 'max(20, height_mm - lid_height_mm - has_collar * collar_height_mm)',
    },
    // The collar sits 20 mm into the body, shows above it and carries the lid.
    { key: 'collar_tube_mm', unit: 'mm', formula: 'lid_height_mm + collar_height_mm + 20' },
    // Tube stock is priced at a 75 mm diameter, so wider tubes cost more a metre.
    { key: 'tube_m', unit: 'm', formula: '(body_tube_mm + lid_height_mm + 10) / 1000 * diameter_mm / 75' },
    { key: 'collar_m', unit: 'm', formula: '(collar_tube_mm + 5) / 1000 * (diameter_mm - 2 * wall_mm) / 75' },
    // Wraps overlap 10 mm at the seam and turn in 15 mm at each end.
    { key: 'body_wrap_w', unit: 'mm', formula: 'circ_mm + 10' },
    { key: 'body_wrap_h', unit: 'mm', formula: 'body_tube_mm + 30' },
    { key: 'lid_wrap_h', unit: 'mm', formula: 'lid_height_mm + 30' },
    { key: 'collar_wrap_w', unit: 'mm', formula: '3.1416 * (diameter_mm - 2 * wall_mm) + 10' },
    { key: 'collar_wrap_h', unit: 'mm', formula: 'collar_height_mm + 30' },
    // The base and the lid top are two discs: one blank holds both.
    { key: 'disc_pair_w', unit: 'mm', formula: '2 * diameter_mm + 6' },
    { key: 'disc_wrap_pair_w', unit: 'mm', formula: '2 * (diameter_mm + 30) + 6' },
    { key: 'insert_mm', unit: 'mm', formula: 'diameter_mm - 2 * wall_mm - 2' },
    {
      key: 'glued_area_m2',
      unit: 'm²',
      formula: '(body_wrap_w * (body_wrap_h + lid_wrap_h) + collar_wrap_w * collar_wrap_h * has_collar) / 1000000',
    },
  ],

  materials: [
    {
      key: 'tube',
      label: 'Kraft tube — body and lid',
      materialId: KRAFT_TUBE.id,
      mode: 'PER_UNIT',
      condition: 'make == 1',
      quantityFormula: 'tube_m',
    },
    {
      key: 'collar_tube',
      label: 'Kraft tube — collar',
      materialId: KRAFT_TUBE.id,
      mode: 'PER_UNIT',
      condition: 'make == 1 && collar',
      quantityFormula: 'collar_m',
    },
    {
      key: 'discs',
      label: 'Greyboard — base and lid discs',
      materialId: GREYBOARD.id,
      mode: 'SHEET_NEST',
      condition: 'make == 1',
      blankWidthFormula: 'disc_pair_w',
      blankHeightFormula: 'diameter_mm',
      gutterMm: 3,
    },
    {
      key: 'body_wrap',
      label: 'Printed wrap — body',
      materialId: UNCOATED_IVORY_140.id,
      mode: 'SHEET_NEST',
      condition: 'make == 1',
      blankWidthFormula: 'body_wrap_w',
      blankHeightFormula: 'body_wrap_h',
      gutterMm: 4,
    },
    {
      key: 'lid_wrap',
      label: 'Printed wrap — lid',
      materialId: UNCOATED_IVORY_140.id,
      mode: 'SHEET_NEST',
      condition: 'make == 1',
      blankWidthFormula: 'body_wrap_w',
      blankHeightFormula: 'lid_wrap_h',
      gutterMm: 4,
    },
    {
      key: 'disc_wrap',
      label: 'Wrap — base and lid top',
      materialId: UNCOATED_IVORY_140.id,
      mode: 'SHEET_NEST',
      condition: 'make == 1',
      blankWidthFormula: 'disc_wrap_pair_w',
      blankHeightFormula: 'diameter_mm + 30',
      gutterMm: 4,
    },
    {
      key: 'collar_wrap',
      label: 'Antique-gold collar wrap',
      materialId: METALLIC_GOLD_120.id,
      mode: 'SHEET_NEST',
      condition: 'make == 1 && collar',
      blankWidthFormula: 'collar_wrap_w',
      blankHeightFormula: 'collar_wrap_h',
      gutterMm: 4,
    },
    {
      key: 'glue',
      label: 'Adhesive',
      materialId: PVA_GLUE.id,
      mode: 'PER_UNIT',
      condition: 'make == 1',
      quantityFormula: 'glued_area_m2 * 0.03',
    },
    foilMaterial(' && make == 1'),
    {
      key: 'eva',
      label: 'Flocked EVA insert',
      materialId: FLOCKED_EVA.id,
      mode: 'SHEET_NEST',
      condition: "make == 1 && insert == 'flocked EVA'",
      blankWidthFormula: 'insert_mm',
      blankHeightFormula: 'insert_mm',
      gutterMm: 5,
    },
    {
      key: 'ribbon',
      label: 'Ribbon pull',
      materialId: RIBBON.id,
      mode: 'PER_UNIT',
      condition: 'make == 1 && ribbon',
      quantityFormula: '0.25',
    },
    ...SOURCE_MATERIALS,
  ],

  operations: [
    {
      key: 'print',
      label: 'Print wrap sheets',
      workCenterId: PRESS_OFFSET.id,
      sequence: 10,
      branch: 'wrap-prep',
      condition: 'make == 1 && colours > 0',
      setupMinutesFormula: '30 + 15 * colours',
      runMinutesFormula: '(body_wrap_units + lid_wrap_units + disc_wrap_units) / 1200 * 60',
    },
    ...foilAndDebossOperations(20, 'wrap-prep', ' && make == 1'),
    {
      key: 'cut_tubes',
      label: 'Cut tubes to length',
      workCenterId: TUBE_CUTTER.id,
      sequence: 30,
      branch: 'tube-prep',
      condition: 'make == 1',
      // Body, lid and collar: about six seconds a cut.
      runMinutesFormula: 'quantity * (2 + has_collar) * 6 / 60',
    },
    {
      key: 'cut_discs',
      label: 'Die-cut base and lid discs',
      workCenterId: DIE_CUTTER.id,
      sequence: 35,
      branch: 'tube-prep',
      condition: 'make == 1',
      runMinutesFormula: 'discs_units / 900 * 60',
    },
    {
      key: 'cut_insert',
      label: 'Cut EVA inserts',
      workCenterId: DIE_CUTTER.id,
      sequence: 38,
      branch: 'insert-prep',
      condition: "make == 1 && insert == 'flocked EVA'",
      // Thick foam runs slowly: about a sheet a minute.
      runMinutesFormula: 'eva_units',
    },
    {
      key: 'wrap',
      label: 'Hand-wrap tubes and fit discs',
      workCenterId: HAND_FINISH.id,
      sequence: 40,
      condition: 'make == 1',
      // Body, lid and two discs, plus the collar: mostly hand work.
      runMinutesFormula: 'quantity * (14 + 4 * has_collar)',
    },
    {
      key: 'fit_out',
      label: 'Fit insert and ribbon',
      workCenterId: HAND_FINISH.id,
      sequence: 50,
      condition: "make == 1 && (ribbon || insert != 'none')",
      runMinutesFormula: "quantity * ((ribbon ? 1 : 0) + (insert != 'none' ? 1 : 0))",
    },
    {
      key: 'qc_pack',
      label: 'QC and pack',
      workCenterId: QC_PACK.id,
      sequence: 60,
      // Bought-in stock is still counted and inspected on arrival.
      runMinutesFormula: 'quantity * (make == 1 ? 20 : 8) / 60',
    },
  ],

  tooling: [
    { key: 'disc_die', label: 'Disc cutting die', toolingId: 'disc-die', condition: 'make == 1' },
    {
      key: 'insert_die',
      label: 'Insert cutting die',
      toolingId: 'insert-die',
      condition: "make == 1 && insert == 'flocked EVA'",
    },
    ...foilAndDebossTooling(' && make == 1'),
    { key: 'sample', label: 'Pre-production sample', toolingId: 'sample-cylinder', condition: 'make == 1' },
  ],

  pricing: LUXURY_PRICING,
};

/* ------------------------------------------------------------------ *
 * 2. E-flute flat-lay mailer (roll end, tuck front)
 * ------------------------------------------------------------------ */

export const EFLUTE_MAILER_CATALOG: CostingCatalog = {
  materials: {
    [EFLUTE_BOARD.id]: EFLUTE_BOARD,
    [LINER_IVORY_120.id]: LINER_IVORY_120,
    [FLEXO_INK.id]: FLEXO_INK,
    [PVA_GLUE.id]: PVA_GLUE,
    [PEEL_SEAL_TAPE.id]: PEEL_SEAL_TAPE,
    [TEAR_TAPE.id]: TEAR_TAPE,
    [FOLDING_BOXBOARD_350.id]: FOLDING_BOXBOARD_350,
    [WAX_SEAL_STICKER.id]: WAX_SEAL_STICKER,
    [KRAFT_SLEEVE.id]: KRAFT_SLEEVE,
    [BOUGHT_IN_AED.id]: BOUGHT_IN_AED,
  },
  workCenters: {
    'press-offset': PRESS_OFFSET,
    [FLEXO_FLOOD.id]: FLEXO_FLOOD,
    [FLUTE_LAMINATOR.id]: FLUTE_LAMINATOR,
    [DIE_CUTTER.id]: DIE_CUTTER,
    assembly: ASSEMBLY,
    [QC_PACK.id]: QC_PACK,
  },
  tooling: {
    'mailer-die': { id: 'mailer-die', name: 'Mailer cutting die', cost: 400, amortize: true, reusable: true },
    'cradle-die': { id: 'cradle-die', name: 'Cradle cutting die', cost: 250, amortize: true, reusable: true },
    'sample-mailer': { id: 'sample-mailer', name: 'Pre-production sample', cost: 300, amortize: true, reusable: false },
  },
};

export const EFLUTE_MAILER_TEMPLATE: ProductTemplate = {
  id: 'eflute-mailer',
  version: 1,
  name: 'Shipping mailer — E-flute, roll end tuck front',
  description:
    'Die-cut E-flute mailer (FEFCO 0427 style) with a printed ivory liner, optional flood-printed inside, peel-and-seal, tear strip, paperboard cradle, wax-seal sticker and kraft sleeve.',
  currency: 'AED',
  blankPreview: null,

  parameters: [
    { key: 'length_mm', label: 'Inside length', type: 'NUMBER', unit: 'mm', defaultValue: 192, min: 60, max: 600 },
    { key: 'width_mm', label: 'Inside width', type: 'NUMBER', unit: 'mm', defaultValue: 146, min: 40, max: 450 },
    { key: 'height_mm', label: 'Inside height', type: 'NUMBER', unit: 'mm', defaultValue: 79, min: 15, max: 250 },
    { ...PRINT_PARAMETER, label: 'Outside print' },
    {
      key: 'inside_print',
      label: 'Inside print',
      type: 'ENUM',
      options: ['none', 'solid colour'],
      defaultValue: 'solid colour',
    },
    { key: 'peel_seal', label: 'Peel-and-seal strip', type: 'BOOLEAN', defaultValue: true },
    { key: 'tear_strip', label: 'Tear strip', type: 'BOOLEAN', defaultValue: true },
    { key: 'cradle', label: 'Paperboard cradle', type: 'BOOLEAN', defaultValue: true },
    {
      key: 'cradle_height_mm',
      label: 'Cradle wall height',
      type: 'NUMBER',
      unit: 'mm',
      defaultValue: 35,
      min: 10,
      max: 150,
    },
    { key: 'wax_seal', label: 'Wax-seal sticker', type: 'BOOLEAN', defaultValue: false },
    { key: 'kraft_sleeve', label: 'Kraft transit sleeve', type: 'BOOLEAN', defaultValue: false },
    ...SOURCE_PARAMETERS,
  ],

  derived: [
    MAKE,
    COLOURS,
    // Roll-end side walls fold double with locking ears; the lid carries a
    // tuck flap. A placeholder net, close enough to buy board against.
    { key: 'blank_w', unit: 'mm', formula: 'length_mm + 4 * height_mm + 30' },
    { key: 'blank_h', unit: 'mm', formula: '2 * width_mm + 3 * height_mm + 50' },
    { key: 'blank_m2', unit: 'm²', formula: 'blank_w * blank_h / 1000000' },
    { key: 'cradle_w', unit: 'mm', formula: 'length_mm + 2 * cradle_height_mm' },
    { key: 'cradle_h', unit: 'mm', formula: 'width_mm + 2 * cradle_height_mm' },
  ],

  materials: [
    {
      key: 'board',
      label: 'E-flute board',
      materialId: EFLUTE_BOARD.id,
      mode: 'SHEET_NEST',
      condition: 'make == 1',
      blankWidthFormula: 'blank_w',
      blankHeightFormula: 'blank_h',
      gutterMm: 5,
    },
    {
      key: 'liner',
      label: 'Printed ivory liner',
      materialId: LINER_IVORY_120.id,
      mode: 'SHEET_NEST',
      condition: 'make == 1',
      blankWidthFormula: 'blank_w',
      blankHeightFormula: 'blank_h',
      gutterMm: 5,
    },
    {
      key: 'lam_glue',
      label: 'Laminating adhesive',
      materialId: PVA_GLUE.id,
      mode: 'PER_UNIT',
      condition: 'make == 1',
      quantityFormula: 'blank_m2 * 0.02',
    },
    {
      key: 'inside_ink',
      label: 'Inside flood ink',
      materialId: FLEXO_INK.id,
      mode: 'PER_UNIT',
      condition: "make == 1 && inside_print != 'none'",
      // A solid flood lays down about twice what line work does.
      quantityFormula: 'blank_m2 * 0.006',
    },
    {
      key: 'peel_seal_tape',
      label: 'Peel-and-seal strip',
      materialId: PEEL_SEAL_TAPE.id,
      mode: 'PER_UNIT',
      condition: 'make == 1 && peel_seal',
      quantityFormula: '(length_mm + 20) / 1000',
    },
    {
      key: 'tear_tape',
      label: 'Tear strip',
      materialId: TEAR_TAPE.id,
      mode: 'PER_UNIT',
      condition: 'make == 1 && tear_strip',
      quantityFormula: '(length_mm + 20) / 1000',
    },
    {
      key: 'cradle_board',
      label: 'Cradle board',
      materialId: FOLDING_BOXBOARD_350.id,
      mode: 'SHEET_NEST',
      condition: 'make == 1 && cradle',
      blankWidthFormula: 'cradle_w',
      blankHeightFormula: 'cradle_h',
      gutterMm: 3,
    },
    // Stickers and sleeves are bought ready-made either way.
    {
      key: 'wax_seal_sticker',
      label: 'Wax-seal sticker',
      materialId: WAX_SEAL_STICKER.id,
      mode: 'PER_UNIT',
      condition: 'wax_seal',
      quantityFormula: '1',
    },
    {
      key: 'sleeve',
      label: 'Kraft transit sleeve',
      materialId: KRAFT_SLEEVE.id,
      mode: 'PER_UNIT',
      condition: 'kraft_sleeve',
      quantityFormula: '1',
    },
    ...SOURCE_MATERIALS,
  ],

  operations: [
    {
      key: 'print_liner',
      label: 'Print outside liner',
      workCenterId: PRESS_OFFSET.id,
      sequence: 10,
      branch: 'liner',
      condition: 'make == 1 && colours > 0',
      setupMinutesFormula: '30 + 15 * colours',
      runMinutesFormula: 'liner_units / 1200 * 60',
    },
    {
      key: 'flood_inside',
      label: 'Flood-print inside',
      workCenterId: FLEXO_FLOOD.id,
      sequence: 15,
      branch: 'board',
      condition: "make == 1 && inside_print != 'none'",
      runMinutesFormula: 'board_units / 800 * 60',
    },
    {
      key: 'laminate',
      label: 'Laminate liner to board',
      workCenterId: FLUTE_LAMINATOR.id,
      sequence: 20,
      condition: 'make == 1',
      runMinutesFormula: 'board_units / 600 * 60',
    },
    {
      key: 'diecut',
      label: 'Die-cut and crease mailers',
      workCenterId: DIE_CUTTER.id,
      sequence: 30,
      condition: 'make == 1',
      runMinutesFormula: 'board_units / 700 * 60',
    },
    {
      key: 'cut_cradle',
      label: 'Die-cut cradles',
      workCenterId: DIE_CUTTER.id,
      sequence: 35,
      branch: 'cradle',
      condition: 'make == 1 && cradle',
      runMinutesFormula: 'cradle_board_units / 1200 * 60',
    },
    {
      key: 'apply_tapes',
      label: 'Apply peel-and-seal and tear strip',
      workCenterId: ASSEMBLY.id,
      sequence: 40,
      condition: 'make == 1 && (peel_seal || tear_strip)',
      runMinutesFormula: 'quantity * ((peel_seal ? 4 : 0) + (tear_strip ? 4 : 0)) / 60',
    },
    {
      key: 'qc_pack',
      label: 'Count, bundle flat and pack',
      workCenterId: QC_PACK.id,
      sequence: 50,
      runMinutesFormula: 'quantity * (make == 1 ? 6 : 4) / 60',
    },
  ],

  tooling: [
    { key: 'mailer_die', label: 'Mailer cutting die', toolingId: 'mailer-die', condition: 'make == 1' },
    { key: 'cradle_die', label: 'Cradle cutting die', toolingId: 'cradle-die', condition: 'make == 1 && cradle' },
    { key: 'sample', label: 'Pre-production sample', toolingId: 'sample-mailer', condition: 'make == 1' },
  ],

  pricing: LUXURY_PRICING,
};

/* ------------------------------------------------------------------ *
 * 3. Folded insert card
 * ------------------------------------------------------------------ */

export const FOLDED_CARD_CATALOG: CostingCatalog = {
  materials: {
    [COTTON_IVORY_400.id]: COTTON_IVORY_400,
    [HOT_FOIL_GOLD.id]: HOT_FOIL_GOLD,
    [BOUGHT_IN_AED.id]: BOUGHT_IN_AED,
  },
  workCenters: {
    'press-offset': PRESS_OFFSET,
    [FOIL_PRESS.id]: FOIL_PRESS,
    [DIE_CUTTER.id]: DIE_CUTTER,
    assembly: ASSEMBLY,
    [QC_PACK.id]: QC_PACK,
  },
  tooling: {
    'card-die': { id: 'card-die', name: 'Card cutting and creasing die', cost: 150, amortize: true, reusable: true },
    [FOIL_BLOCK.id]: FOIL_BLOCK,
    [DEBOSS_BLOCK.id]: DEBOSS_BLOCK,
  },
};

export const FOLDED_CARD_TEMPLATE: ProductTemplate = {
  id: 'folded-card',
  version: 1,
  name: 'Insert card — folded',
  description:
    'A brand or care card on heavy uncoated card, printed one or both sides, creased and folded once, with optional foil and debossing.',
  currency: 'AED',
  blankPreview: null,

  parameters: [
    { key: 'folded_w_mm', label: 'Folded width', type: 'NUMBER', unit: 'mm', defaultValue: 88, min: 30, max: 400 },
    { key: 'folded_h_mm', label: 'Folded height', type: 'NUMBER', unit: 'mm', defaultValue: 124, min: 30, max: 400 },
    {
      key: 'fold',
      label: 'Fold',
      type: 'ENUM',
      options: ['side', 'top', 'none'],
      defaultValue: 'side',
      help: 'Side opens like a book, top opens like a tent card; none is a flat card.',
    },
    PRINT_PARAMETER,
    { key: 'sides', label: 'Printed sides', type: 'ENUM', options: ['one side', 'both sides'], defaultValue: 'both sides' },
    ...foilAndDebossParameters({ foil: 30, deboss: 30 }),
    ...SOURCE_PARAMETERS,
  ],

  derived: [
    MAKE,
    COLOURS,
    { key: 'passes', formula: "sides == 'both sides' ? 2 : 1" },
    { key: 'flat_w', unit: 'mm', formula: "fold == 'side' ? 2 * folded_w_mm : folded_w_mm" },
    { key: 'flat_h', unit: 'mm', formula: "fold == 'top' ? 2 * folded_h_mm : folded_h_mm" },
  ],

  materials: [
    {
      key: 'card',
      label: 'Cotton-blend card',
      materialId: COTTON_IVORY_400.id,
      mode: 'SHEET_NEST',
      condition: 'make == 1',
      blankWidthFormula: 'flat_w + 6',
      blankHeightFormula: 'flat_h + 6',
      gutterMm: 3,
    },
    foilMaterial(' && make == 1'),
    ...SOURCE_MATERIALS,
  ],

  operations: [
    {
      key: 'print',
      label: 'Print card sheets',
      workCenterId: PRESS_OFFSET.id,
      sequence: 10,
      condition: 'make == 1 && colours > 0',
      setupMinutesFormula: '(30 + 15 * colours) * passes',
      runMinutesFormula: 'card_units * passes / 1200 * 60',
    },
    ...foilAndDebossOperations(20, null, ' && make == 1'),
    {
      key: 'diecut',
      label: 'Die-cut and crease',
      workCenterId: DIE_CUTTER.id,
      sequence: 30,
      condition: 'make == 1',
      runMinutesFormula: 'card_units / 900 * 60',
    },
    {
      key: 'fold_cards',
      label: 'Fold cards',
      workCenterId: ASSEMBLY.id,
      sequence: 40,
      condition: "make == 1 && fold != 'none'",
      runMinutesFormula: 'quantity * 3 / 60',
    },
    {
      key: 'qc_pack',
      label: 'Count and pack',
      workCenterId: QC_PACK.id,
      sequence: 50,
      runMinutesFormula: 'quantity * 2 / 60',
    },
  ],

  tooling: [
    { key: 'card_die', label: 'Card cutting die', toolingId: 'card-die', condition: 'make == 1' },
    ...foilAndDebossTooling(' && make == 1'),
  ],

  pricing: { ...LUXURY_PRICING, minCharge: 300 },
};
