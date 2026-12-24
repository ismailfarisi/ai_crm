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
  LAMINATOR,
  PVA_GLUE,
  QC_PACK,
} from './shared-primitives';

/**
 * The bags a packaging house is asked for beside its boxes, and a template
 * for anything it buys in and resells.
 *
 * - Paper carrier bags, kraft or art paper, with handles.
 * - Fabric bags: dust bags, drawstring pouches and totes.
 * - Bought-in items: punnets, leno bags, cartons from a converter, anything
 *   priced from a supplier's quote plus freight, handling and margin.
 *
 * Rates are AED placeholders for UAE work, December 2026. They are not
 * supplier quotes: replace them in Catalog > Materials, Work centres and
 * Tooling as real prices come in. The two bag templates can be bought in
 * too, like the luxury templates: set "Made by" to "buy from factory".
 */

/* ------------------------------------------------------------------ *
 * Shared
 * ------------------------------------------------------------------ */

const PRESS_OFFSET = RIGID_BOX_STARTER_CATALOG.workCenters['press-offset'];
const ASSEMBLY = RIGID_BOX_STARTER_CATALOG.workCenters.assembly;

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
    internal: true,
    help: 'What the factory charges you for one piece, landed at their door.',
  },
  {
    key: 'freight_per_order',
    label: 'Freight and duty for the order',
    type: 'NUMBER',
    unit: 'AED',
    defaultValue: 0,
    min: 0,
    max: 10000000,
    internal: true,
    help: 'Shipping, customs and clearing for the whole order, not per piece.',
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

/** Bags are a mid-margin line: less hand finishing than a rigid box. */
const BAG_PRICING: ProductTemplate['pricing'] = {
  method: 'MARGIN',
  rate: 0.35,
  overheadPct: 0.05,
  minCharge: 400,
  roundUnitPriceTo: 0.05,
};

/* ------------------------------------------------------------------ *
 * 1. Paper carrier bag
 * ------------------------------------------------------------------ */

const KRAFT_120: Material = {
  id: 'paper-kraft-120',
  sku: 'PAP-KRAFT-120-1000X1400',
  name: 'Brown kraft paper 120gsm, 100 × 140',
  uom: 'SHEET',
  costPerUom: 1.6,
  sheetWidthMm: 1000,
  sheetHeightMm: 1400,
  grain: 'LENGTH',
  wastePct: 0.05,
};

const ART_210: Material = {
  id: 'paper-art-210',
  sku: 'PAP-ART-210-1000X1400',
  name: 'Coated art paper 210gsm, 100 × 140',
  uom: 'SHEET',
  costPerUom: 3.1,
  sheetWidthMm: 1000,
  sheetHeightMm: 1400,
  grain: 'LENGTH',
  wastePct: 0.05,
};

const TWISTED_HANDLE: Material = {
  id: 'handle-twisted-paper',
  sku: 'HDL-TWIST-PAPER',
  name: 'Twisted paper handle, pair',
  uom: 'EACH',
  costPerUom: 0.18,
  wastePct: 0.02,
};

const ROPE: Material = {
  id: 'rope-cotton-6mm',
  sku: 'ROPE-COTTON-6',
  name: 'Cotton rope 6 mm',
  uom: 'METRE',
  costPerUom: 0.45,
  wastePct: 0.03,
};

const RIBBON = RIGID_BOX_STARTER_CATALOG.materials['ribbon-25mm'];

const TOP_CARD: Material = {
  id: 'card-reinforce-300',
  sku: 'CARD-REINF-300',
  name: 'Top reinforcement card 300gsm, strip',
  uom: 'EACH',
  costPerUom: 0.06,
};

const LAM_FILM_BAG: Material = {
  id: 'lam-film-760',
  sku: 'LAM-FILM-760',
  name: 'Laminating film, 760 mm roll',
  uom: 'METRE',
  costPerUom: 1.1,
  wastePct: 0.05,
};

export const PAPER_BAG_CATALOG: CostingCatalog = {
  materials: {
    [KRAFT_120.id]: KRAFT_120,
    [ART_210.id]: ART_210,
    [TWISTED_HANDLE.id]: TWISTED_HANDLE,
    [ROPE.id]: ROPE,
    [RIBBON.id]: RIBBON,
    [TOP_CARD.id]: TOP_CARD,
    [LAM_FILM_BAG.id]: LAM_FILM_BAG,
    [PVA_GLUE.id]: PVA_GLUE,
    [HOT_FOIL_GOLD.id]: HOT_FOIL_GOLD,
    [BOUGHT_IN_AED.id]: BOUGHT_IN_AED,
  },
  workCenters: {
    'press-offset': PRESS_OFFSET,
    [LAMINATOR.id]: LAMINATOR,
    [FOIL_PRESS.id]: FOIL_PRESS,
    [DIE_CUTTER.id]: DIE_CUTTER,
    assembly: ASSEMBLY,
    [QC_PACK.id]: QC_PACK,
  },
  tooling: {
    'bag-die': { id: 'bag-die', name: 'Bag cutting and creasing die', cost: 450, amortize: true, reusable: true },
    [FOIL_BLOCK.id]: FOIL_BLOCK,
    [DEBOSS_BLOCK.id]: DEBOSS_BLOCK,
  },
};

export const PAPER_BAG_TEMPLATE: ProductTemplate = {
  id: 'paper-bag',
  version: 1,
  name: 'Paper carrier bag',
  description:
    'A hand-finished paper bag with a gusset and a turned-over top, printed, optionally laminated and foiled, with twisted paper, rope or ribbon handles.',
  currency: 'AED',
  blankPreview: null,

  parameters: [
    {
      key: 'width_mm',
      label: 'Width',
      type: 'NUMBER',
      unit: 'mm',
      defaultValue: 250,
      min: 80,
      max: 450,
      help: 'Larger bags are made from two panels; quote those by hand.',
    },
    { key: 'gusset_mm', label: 'Gusset (depth)', type: 'NUMBER', unit: 'mm', defaultValue: 100, min: 40, max: 200 },
    { key: 'height_mm', label: 'Height', type: 'NUMBER', unit: 'mm', defaultValue: 300, min: 100, max: 500 },
    {
      key: 'paper',
      label: 'Paper',
      type: 'ENUM',
      options: ['kraft 120gsm', 'art paper 210gsm'],
      defaultValue: 'art paper 210gsm',
    },
    {
      key: 'print',
      label: 'Print',
      type: 'ENUM',
      options: ['none', '1 colour', '4 colour'],
      defaultValue: '1 colour',
    },
    {
      key: 'lamination',
      label: 'Lamination',
      type: 'ENUM',
      options: ['none', 'matt', 'gloss'],
      defaultValue: 'matt',
    },
    {
      key: 'handle',
      label: 'Handles',
      type: 'ENUM',
      options: ['twisted paper', 'cotton rope', 'ribbon', 'die-cut'],
      defaultValue: 'cotton rope',
    },
    ...foilAndDebossParameters({ foil: 60, deboss: 60 }),
    ...SOURCE_PARAMETERS,
  ],

  derived: [
    MAKE,
    { key: 'colours', formula: "print == '4 colour' ? 4 : (print == '1 colour' ? 1 : 0)" },
    // Front, back and both gussets side by side, plus a 20 mm glue flap.
    { key: 'flat_w', unit: 'mm', formula: '2 * (width_mm + gusset_mm) + 20' },
    // The height, the folded base (three quarters of the gusset) and a 40 mm turn-over at the top.
    { key: 'flat_h', unit: 'mm', formula: 'height_mm + gusset_mm * 0.75 + 40' },
    { key: 'kraft', formula: "paper == 'kraft 120gsm' ? 1 : 0" },
  ],

  materials: [
    {
      key: 'kraft_sheet',
      label: 'Kraft paper',
      materialId: KRAFT_120.id,
      mode: 'SHEET_NEST',
      condition: 'make == 1 && kraft == 1',
      blankWidthFormula: 'flat_w',
      blankHeightFormula: 'flat_h',
      gutterMm: 4,
    },
    {
      key: 'art_sheet',
      label: 'Art paper',
      materialId: ART_210.id,
      mode: 'SHEET_NEST',
      condition: 'make == 1 && kraft == 0',
      blankWidthFormula: 'flat_w',
      blankHeightFormula: 'flat_h',
      gutterMm: 4,
    },
    {
      key: 'film',
      label: 'Laminating film',
      materialId: LAM_FILM_BAG.id,
      mode: 'FIXED',
      condition: "make == 1 && lamination != 'none'",
      quantityFormula: '(kraft_sheet_units + art_sheet_units) * 1.05',
    },
    {
      key: 'twisted',
      label: 'Twisted paper handles',
      materialId: TWISTED_HANDLE.id,
      mode: 'PER_UNIT',
      condition: "make == 1 && handle == 'twisted paper'",
      quantityFormula: '1',
    },
    {
      key: 'rope',
      label: 'Rope handles',
      materialId: ROPE.id,
      mode: 'PER_UNIT',
      condition: "make == 1 && handle == 'cotton rope'",
      quantityFormula: '2 * 0.45',
    },
    {
      key: 'ribbon',
      label: 'Ribbon handles',
      materialId: RIBBON.id,
      mode: 'PER_UNIT',
      condition: "make == 1 && handle == 'ribbon'",
      quantityFormula: '2 * 0.5',
    },
    {
      key: 'top_card',
      label: 'Top reinforcement',
      materialId: TOP_CARD.id,
      mode: 'PER_UNIT',
      condition: "make == 1 && handle != 'die-cut'",
      quantityFormula: '2',
    },
    {
      key: 'glue',
      label: 'Glue',
      materialId: PVA_GLUE.id,
      mode: 'PER_UNIT',
      condition: 'make == 1',
      quantityFormula: '0.004',
    },
    foilMaterial(' && make == 1'),
    ...SOURCE_MATERIALS,
  ],

  operations: [
    {
      key: 'print',
      label: 'Print bag sheets',
      workCenterId: PRESS_OFFSET.id,
      sequence: 10,
      condition: 'make == 1 && colours > 0',
      setupMinutesFormula: '30 + 15 * colours',
      runMinutesFormula: '(kraft_sheet_units + art_sheet_units) / 1000 * 60',
    },
    {
      key: 'laminate',
      label: 'Laminate',
      workCenterId: LAMINATOR.id,
      sequence: 20,
      condition: "make == 1 && lamination != 'none'",
      runMinutesFormula: '(kraft_sheet_units + art_sheet_units) / 600 * 60',
    },
    ...foilAndDebossOperations(25, null, ' && make == 1'),
    {
      key: 'diecut',
      label: 'Die-cut and crease',
      workCenterId: DIE_CUTTER.id,
      sequence: 30,
      condition: 'make == 1',
      runMinutesFormula: '(kraft_sheet_units + art_sheet_units) / 800 * 60',
    },
    {
      key: 'form_bag',
      label: 'Fold, glue and form the bag',
      workCenterId: ASSEMBLY.id,
      sequence: 40,
      condition: 'make == 1',
      runMinutesFormula: 'quantity * 2.5',
    },
    {
      key: 'fit_handles',
      label: 'Punch and fit handles',
      workCenterId: ASSEMBLY.id,
      sequence: 45,
      condition: "make == 1 && handle != 'die-cut'",
      runMinutesFormula: 'quantity * 1',
    },
    {
      key: 'qc_pack',
      label: 'Count, flatten and pack',
      workCenterId: QC_PACK.id,
      sequence: 50,
      runMinutesFormula: 'quantity * (make == 1 ? 4 : 3) / 60',
    },
  ],

  tooling: [
    { key: 'bag_die', label: 'Bag cutting die', toolingId: 'bag-die', condition: 'make == 1' },
    ...foilAndDebossTooling(' && make == 1'),
  ],

  pricing: BAG_PRICING,
};

/* ------------------------------------------------------------------ *
 * 2. Fabric bag: dust bag, pouch or tote
 * ------------------------------------------------------------------ */

/** Fabric on 1.5 m wide rolls, bought by the running metre. */
const ROLL_WIDTH_M = 1.5;
const fabric = (id: string, name: string, costPerM2: number): Material => ({
  id,
  sku: id.toUpperCase(),
  name: `${name}, 1.5 m roll`,
  uom: 'METRE',
  costPerUom: Math.round(costPerM2 * ROLL_WIDTH_M * 100) / 100,
  wastePct: 0.08,
});

const COTTON = fabric('fabric-cotton-calico', 'Cotton calico, 140 gsm', 6);
const CANVAS = fabric('fabric-cotton-canvas', 'Cotton canvas, 280 gsm', 12);
const NON_WOVEN = fabric('fabric-non-woven', 'Non-woven polypropylene, 80 gsm', 2.5);
const VELVET = fabric('fabric-velvet', 'Polyester velvet', 14);
const SATIN = fabric('fabric-satin', 'Polyester satin', 9);
const JUTE = fabric('fabric-jute', 'Laminated jute', 11);

const CORD: Material = {
  id: 'cord-drawstring',
  sku: 'CORD-DRAW-4MM',
  name: 'Drawstring cord 4 mm',
  uom: 'METRE',
  costPerUom: 0.3,
  wastePct: 0.03,
};

const ZIP: Material = {
  id: 'zip-20cm',
  sku: 'ZIP-NYLON-20',
  name: 'Nylon zip, 20 cm',
  uom: 'EACH',
  costPerUom: 0.9,
};

const WEBBING: Material = {
  id: 'webbing-25mm',
  sku: 'WEB-COTTON-25',
  name: 'Cotton webbing 25 mm',
  uom: 'METRE',
  costPerUom: 0.8,
  wastePct: 0.03,
};

const SCREEN_INK: Material = {
  id: 'ink-screen-textile',
  sku: 'INK-SCREEN-TEX',
  name: 'Textile screen ink',
  uom: 'KG',
  costPerUom: 85,
};

const SEWING: WorkCenter = {
  id: 'sewing',
  name: 'Cutting and sewing',
  setupMinutes: 30,
  machineCostPerHour: 6,
  laborCostPerHour: 18,
  scrapPct: 0.02,
  minChargeMinutes: 60,
  dailyCapacityMinutes: 960,
};

const SCREEN_PRINT: WorkCenter = {
  id: 'screen-print',
  name: 'Screen printing',
  setupMinutes: 30,
  machineCostPerHour: 25,
  laborCostPerHour: 20,
  scrapPct: 0.02,
  minChargeMinutes: 30,
  dailyCapacityMinutes: 480,
};

export const FABRIC_BAG_CATALOG: CostingCatalog = {
  materials: {
    [COTTON.id]: COTTON,
    [CANVAS.id]: CANVAS,
    [NON_WOVEN.id]: NON_WOVEN,
    [VELVET.id]: VELVET,
    [SATIN.id]: SATIN,
    [JUTE.id]: JUTE,
    [CORD.id]: CORD,
    [ZIP.id]: ZIP,
    [WEBBING.id]: WEBBING,
    [SCREEN_INK.id]: SCREEN_INK,
    [BOUGHT_IN_AED.id]: BOUGHT_IN_AED,
  },
  workCenters: {
    [SEWING.id]: SEWING,
    [SCREEN_PRINT.id]: SCREEN_PRINT,
    [QC_PACK.id]: QC_PACK,
  },
  tooling: {
    'screen-1': { id: 'screen-1', name: 'Print screen, first colour', cost: 120, amortize: true, reusable: true },
    'screen-2': { id: 'screen-2', name: 'Print screen, second colour', cost: 120, amortize: true, reusable: true },
  },
};

const FABRIC_OPTIONS = ['cotton', 'canvas', 'non-woven', 'velvet', 'satin', 'jute'];

export const FABRIC_BAG_TEMPLATE: ProductTemplate = {
  id: 'fabric-bag',
  version: 1,
  name: 'Fabric bag — dust bag, pouch or tote',
  description:
    'A sewn fabric bag: a drawstring dust bag or pouch, or a tote with handles, screen printed in one or two colours.',
  currency: 'AED',
  blankPreview: null,

  parameters: [
    { key: 'width_mm', label: 'Width', type: 'NUMBER', unit: 'mm', defaultValue: 300, min: 60, max: 800 },
    { key: 'height_mm', label: 'Height', type: 'NUMBER', unit: 'mm', defaultValue: 400, min: 60, max: 900 },
    { key: 'gusset_mm', label: 'Gusset (depth)', type: 'NUMBER', unit: 'mm', defaultValue: 0, min: 0, max: 300 },
    { key: 'fabric', label: 'Fabric', type: 'ENUM', options: FABRIC_OPTIONS, defaultValue: 'cotton' },
    {
      key: 'closure',
      label: 'Closure',
      type: 'ENUM',
      options: ['drawstring', 'zip', 'none'],
      defaultValue: 'drawstring',
    },
    { key: 'handles', label: 'Carry handles', type: 'BOOLEAN', defaultValue: false },
    {
      key: 'print',
      label: 'Print',
      type: 'ENUM',
      options: ['none', '1 colour', '2 colour'],
      defaultValue: '1 colour',
    },
    ...SOURCE_PARAMETERS,
  ],

  derived: [
    MAKE,
    { key: 'colours', formula: "print == '2 colour' ? 2 : (print == '1 colour' ? 1 : 0)" },
    // Front and back (with the gusset), plus 30 mm of seams and a 60 mm channel or hem.
    {
      key: 'area_m2',
      unit: 'm2',
      formula: '(2 * (width_mm + gusset_mm) + 30) * (height_mm + gusset_mm / 2 + 60) / 1000000',
    },
  ],

  materials: [
    ...FABRIC_OPTIONS.map(
      (name, i): TemplateMaterial => ({
        key: `fabric_${i}`,
        label: `Fabric — ${name}`,
        materialId: [COTTON, CANVAS, NON_WOVEN, VELVET, SATIN, JUTE][i].id,
        mode: 'PER_UNIT',
        condition: `make == 1 && fabric == '${name}'`,
        quantityFormula: `area_m2 / ${ROLL_WIDTH_M}`,
      }),
    ),
    {
      key: 'cord',
      label: 'Drawstring',
      materialId: CORD.id,
      mode: 'PER_UNIT',
      condition: "make == 1 && closure == 'drawstring'",
      quantityFormula: '2 * (width_mm + gusset_mm + 150) / 1000',
    },
    {
      key: 'zip',
      label: 'Zip',
      materialId: ZIP.id,
      mode: 'PER_UNIT',
      condition: "make == 1 && closure == 'zip'",
      quantityFormula: '1',
    },
    {
      key: 'webbing',
      label: 'Handles',
      materialId: WEBBING.id,
      mode: 'PER_UNIT',
      condition: 'make == 1 && handles',
      quantityFormula: '1.2',
    },
    {
      key: 'ink',
      label: 'Screen ink',
      materialId: SCREEN_INK.id,
      mode: 'PER_UNIT',
      condition: 'make == 1 && colours > 0',
      quantityFormula: 'colours * 0.002',
    },
    ...SOURCE_MATERIALS,
  ],

  operations: [
    {
      key: 'print',
      label: 'Screen print panels',
      workCenterId: SCREEN_PRINT.id,
      sequence: 10,
      condition: 'make == 1 && colours > 0',
      setupMinutesFormula: '30 * colours',
      runMinutesFormula: 'quantity * colours * 0.3',
    },
    {
      key: 'cut_sew',
      label: 'Cut and sew',
      workCenterId: SEWING.id,
      sequence: 20,
      condition: 'make == 1',
      runMinutesFormula:
        "quantity * (3 + (closure == 'drawstring' ? 1.5 : 0) + (closure == 'zip' ? 3 : 0) + (handles ? 2 : 0) + (gusset_mm > 0 ? 1.5 : 0))",
    },
    {
      key: 'qc_pack',
      label: 'Check, fold and pack',
      workCenterId: QC_PACK.id,
      sequence: 30,
      runMinutesFormula: 'quantity * (make == 1 ? 6 : 4) / 60',
    },
  ],

  tooling: [
    { key: 'screen_1', label: 'Print screen', toolingId: 'screen-1', condition: 'make == 1 && colours >= 1' },
    { key: 'screen_2', label: 'Second print screen', toolingId: 'screen-2', condition: 'make == 1 && colours >= 2' },
  ],

  pricing: BAG_PRICING,
};

/* ------------------------------------------------------------------ *
 * 3. Bought-in item
 * ------------------------------------------------------------------ */

export const BOUGHT_IN_ITEM_CATALOG: CostingCatalog = {
  materials: { [BOUGHT_IN_AED.id]: BOUGHT_IN_AED },
  workCenters: { [QC_PACK.id]: QC_PACK },
  tooling: {},
};

/**
 * Anything resold as bought: the supplier's unit price and the freight for
 * the order, receiving inspection, then overhead and margin. The trading
 * margin is lower than a made-in-house line; change it per template.
 */
export const BOUGHT_IN_ITEM_TEMPLATE: ProductTemplate = {
  id: 'bought-in-item',
  version: 1,
  name: 'Bought-in item (trading)',
  description:
    'An item bought from a supplier and resold: priced from the supplier price and freight, with receiving inspection, overhead and margin on top.',
  currency: 'AED',
  blankPreview: null,

  parameters: [
    {
      key: 'supplier_unit_price',
      label: 'Supplier unit price',
      type: 'NUMBER',
      unit: 'AED',
      defaultValue: 0,
      min: 0,
      max: 100000,
      internal: true,
      help: 'What the supplier charges you for one piece.',
    },
    {
      key: 'freight_per_order',
      label: 'Freight and duty for the order',
      type: 'NUMBER',
      unit: 'AED',
      defaultValue: 0,
      min: 0,
      max: 10000000,
      internal: true,
    },
    {
      key: 'repack',
      label: 'Count and repack',
      type: 'BOOLEAN',
      defaultValue: false,
      help: 'Counting the goods into the customer’s pack sizes on arrival.',
    },
  ],

  derived: [],

  materials: [
    {
      key: 'bought_in',
      label: 'Supplier price',
      materialId: BOUGHT_IN_AED.id,
      mode: 'PER_UNIT',
      quantityFormula: 'supplier_unit_price',
    },
    {
      key: 'freight',
      label: 'Freight and duty',
      materialId: BOUGHT_IN_AED.id,
      mode: 'FIXED',
      condition: 'freight_per_order > 0',
      quantityFormula: 'freight_per_order',
    },
  ],

  operations: [
    {
      key: 'receive',
      label: 'Receive and inspect',
      workCenterId: QC_PACK.id,
      sequence: 10,
      setupMinutesFormula: '20',
      runMinutesFormula: 'quantity * 0.5 / 60',
    },
    {
      key: 'repack',
      label: 'Count and repack',
      workCenterId: QC_PACK.id,
      sequence: 20,
      condition: 'repack',
      runMinutesFormula: 'quantity * 2 / 60',
    },
  ],

  tooling: [],

  pricing: { method: 'MARGIN', rate: 0.25, overheadPct: 0.05, minCharge: 200, roundUnitPriceTo: 0.01 },
};
