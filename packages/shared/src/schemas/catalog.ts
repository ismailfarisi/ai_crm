import { z } from 'zod';
import { patchOf } from './patch';
import { OVERHEAD_DEFAULT_MONTHS, OVERHEAD_MAX_MONTHS, OVERHEAD_MIN_MONTHS } from '../costing/overhead';
import { BILLING_PRESET_KEYS } from '../orders/billing';

/**
 * Validation for the costing catalog and the quote-line resolver.
 *
 * These schemas are the contract the API and the web forms both enforce.
 * Formula strings are only checked for shape here — the costing engine is the
 * authority on whether a formula parses, because it owns the grammar.
 */

const identifierKey = z
  .string()
  .trim()
  .min(1, 'Key is required')
  .max(60)
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]*$/,
    'Key must start with a letter or underscore and contain only letters, digits and underscores',
  );

const formula = z.string().trim().min(1, 'Formula is required').max(500);
const optionalFormula = formula.nullish().transform((v) => (v == null || v === '' ? undefined : v));

const money = z.coerce.number().min(0).max(1_000_000_000);
const fraction = z.coerce.number().min(0).max(1);
/** Blank is no amount, not zero. */
const optionalMoney = z
  .union([z.literal(''), money])
  .nullish()
  .transform((v) => (v === '' || v == null ? null : v));

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v == null || v === '' ? null : v));

/**
 * Same, but blank becomes `undefined` rather than `null`.
 *
 * Used for fields inside the template model, where the shape is owned by the
 * costing engine's own interfaces (`TemplateParameter`, `DerivedVariable`, …)
 * and those declare optional properties. Emitting `null` here would make the
 * zod output structurally incompatible with the types the engine consumes.
 * Nullable *columns* keep `optionalText`.
 */
const optionalTemplateText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v == null || v === '' ? undefined : v));

/* ------------------------------------------------------------------ *
 * Materials
 * ------------------------------------------------------------------ */

export const materialUomSchema = z.enum(['SHEET', 'METRE', 'M2', 'M3', 'KG', 'EACH', 'AMOUNT']);
export const grainDirectionSchema = z.enum(['NONE', 'LENGTH', 'WIDTH']);

/**
 * Kept unrefined so `.partial()` can derive the update schema — zod 4 refuses
 * to make a refined object partial, since a cross-field rule cannot be
 * evaluated when the fields it compares may be absent.
 */
const materialFields = z.object({
  name: z.string().trim().min(1, 'Name is required').max(160),
  sku: optionalText(60),
  uom: materialUomSchema,
  costPerUom: money,
  sheetWidthMm: z.coerce.number().positive().max(10_000).nullish(),
  sheetHeightMm: z.coerce.number().positive().max(10_000).nullish(),
  grain: grainDirectionSchema.default('NONE'),
  wastePct: fraction.default(0),
  isActive: z.boolean().default(true),
  /** A person confirmed this price with a supplier. Left out, a changed price is an estimate again. */
  costConfirmed: z.boolean().optional(),
});

const sheetDimensionsRequired = {
  message: 'Sheet materials need a sheet width and height',
  path: ['sheetWidthMm'],
};

export const createMaterialSchema = materialFields.refine(
  (value) => value.uom !== 'SHEET' || (value.sheetWidthMm != null && value.sheetHeightMm != null),
  sheetDimensionsRequired,
);

/**
 * The same cross-field rule, but only when the patch actually sets `uom` to
 * SHEET. Patching just the name of an existing sheet material must not be
 * rejected for omitting dimensions it already has.
 */
export const updateMaterialSchema = patchOf(materialFields)
  .refine(
    (value) =>
      value.uom !== 'SHEET' || (value.sheetWidthMm != null && value.sheetHeightMm != null),
    sheetDimensionsRequired,
  );

/* ------------------------------------------------------------------ *
 * Work centres
 * ------------------------------------------------------------------ */

export const createWorkCenterSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(160),
  setupMinutes: z.coerce.number().min(0).max(10_000).default(0),
  machineCostPerHour: money.default(0),
  laborCostPerHour: money.default(0),
  scrapPct: fraction.default(0),
  minChargeMinutes: z.coerce.number().min(0).max(10_000).default(0),
  dailyCapacityMinutes: z.coerce.number().positive().max(10_000).default(480),
  /** For work the shop prices by the piece or the job, like UV printing sent out. */
  usualCost: optionalMoney,
  usualCostPer: z.enum(['piece', 'job']).nullish().transform((v) => v ?? null),
  isActive: z.boolean().default(true),
});

export const updateWorkCenterSchema = patchOf(createWorkCenterSchema);

/* ------------------------------------------------------------------ *
 * Tooling
 * ------------------------------------------------------------------ */

export const createToolingSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(160),
  cost: money,
  amortize: z.boolean().default(true),
  reusable: z.boolean().default(true),
  isActive: z.boolean().default(true),
});

export const updateToolingSchema = patchOf(createToolingSchema);

/* ------------------------------------------------------------------ *
 * Catalog items — the flat, non-parametric case
 * ------------------------------------------------------------------ */

export const createCatalogItemSchema = z.object({
  sku: z.string().trim().min(1, 'SKU is required').max(60),
  name: z.string().trim().min(1, 'Name is required').max(200),
  description: optionalText(1000),
  descriptionAr: optionalText(1000).optional(),
  uom: z.string().trim().max(40).default('Units'),
  listPrice: money,
  standardCost: money.default(0),
  taxRate: z.coerce.number().min(0).max(100).default(0),
  leadTimeDays: z.coerce.number().int().min(0).max(3650).default(0),
  isActive: z.boolean().default(true),
  /** Customer agents may tell customers this item's list price. Off until the owner ticks it. */
  showPriceToCustomers: z.boolean().default(false),
  /** Bought in and resold from stock. Left out: as it is. */
  keepInStock: z.boolean().optional(),
});

export const updateCatalogItemSchema = patchOf(createCatalogItemSchema);

/* ------------------------------------------------------------------ *
 * Product templates
 * ------------------------------------------------------------------ */

export const templateParameterSchema = z.object({
  key: identifierKey,
  label: z.string().trim().min(1).max(120),
  type: z.enum(['NUMBER', 'ENUM', 'BOOLEAN']),
  unit: optionalTemplateText(20),
  defaultValue: z.union([z.number(), z.boolean(), z.string()]).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  options: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  help: optionalTemplateText(300),
  internal: z.boolean().optional(),
});

export const derivedVariableSchema = z.object({
  key: identifierKey,
  label: optionalTemplateText(120),
  formula,
  unit: optionalTemplateText(20),
});

export const templateMaterialSchema = z.object({
  key: identifierKey,
  label: z.string().trim().min(1).max(120),
  materialId: z.uuid(),
  mode: z.enum(['SHEET_NEST', 'PER_UNIT', 'FIXED']),
  blankWidthFormula: optionalFormula,
  blankHeightFormula: optionalFormula,
  marginMm: z.coerce.number().min(0).max(200).optional(),
  gutterMm: z.coerce.number().min(0).max(200).optional(),
  quantityFormula: optionalFormula,
  wastePctFormula: optionalFormula,
  condition: optionalFormula,
});

export const templateOperationSchema = z.object({
  key: identifierKey,
  label: z.string().trim().min(1).max(120),
  workCenterId: z.uuid(),
  sequence: z.coerce.number().int().min(0).max(10_000),
  setupMinutesFormula: optionalFormula,
  runMinutesFormula: formula,
  condition: optionalFormula,
  branch: optionalTemplateText(60),
});

export const templateToolingSchema = z.object({
  key: identifierKey,
  label: z.string().trim().min(1).max(120),
  toolingId: z.uuid(),
  condition: optionalFormula,
});

export const templatePricingSchema = z
  .object({
    method: z.enum(['MARGIN', 'MARKUP']),
    rate: z.coerce.number().min(0).max(100),
    // null: use the shop-wide rate from the costing policy.
    overheadPct: fraction.nullable().default(null),
    minCharge: money.optional(),
    roundUnitPriceTo: z.coerce.number().min(0).max(1000).optional(),
  })
  .refine((value) => value.method !== 'MARGIN' || value.rate < 1, {
    // A 100% margin divides by zero. Markup has no such ceiling.
    message: 'Target margin must be below 1 (100%)',
    path: ['rate'],
  });

export const createProductTemplateSchema = z.object({
  templateKey: z
    .string()
    .trim()
    .min(1, 'Template key is required')
    .max(60)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, digits and hyphens'),
  name: z.string().trim().min(1, 'Name is required').max(200),
  description: optionalText(1000),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'Enter a 3-letter currency code')
    .default('USD'),
  /** Only box templates set this; absent means no flat-blank drawing. */
  blankPreview: z.enum(['RIGID_BOX']).nullable().optional(),
  parameters: z.array(templateParameterSchema).max(60),
  derived: z.array(derivedVariableSchema).max(100).default([]),
  materials: z.array(templateMaterialSchema).max(100),
  operations: z.array(templateOperationSchema).min(1, 'A template needs at least one operation').max(100),
  tooling: z.array(templateToolingSchema).max(50).default([]),
  pricing: templatePricingSchema,
});

/**
 * Templates are versioned immutably, so an update publishes a new version
 * rather than editing the row a quote already points at. Only `isActive` and
 * the human-readable fields can change in place.
 */
export const updateProductTemplateSchema = createProductTemplateSchema
  .omit({ templateKey: true })
  .partial();

/* ------------------------------------------------------------------ *
 * The resolver
 * ------------------------------------------------------------------ */

const parameterValue = z.union([z.number(), z.boolean(), z.string().max(120)]);

const perPieceOrJob = z.enum(['piece', 'job']);

/** A typed operations budget and added operations. See `costing/operations.ts`. */
export const lineOperationsSchema = z.object({
  budget: z
    .object({
      amount: z.coerce.number().positive('Enter the operations budget').max(100_000_000),
      per: perPieceOrJob,
    })
    .nullish(),
  added: z
    .array(
      z.object({
        name: z.string().trim().min(1, 'Name the operation').max(120),
        amount: z.coerce.number().positive('Enter what the operation costs you').max(100_000_000),
        per: perPieceOrJob,
        workCenterId: z.uuid().nullish(),
      }),
    )
    .max(20)
    .optional(),
});

export const resolveLineSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('CATALOG_ITEM'),
    catalogItemId: z.uuid(),
    quantity: z.coerce.number().positive().max(10_000_000),
    discount: z.coerce.number().min(0).max(100).default(0),
  }),
  z.object({
    kind: z.literal('TEMPLATE'),
    templateId: z.uuid(),
    quantity: z.coerce.number().int().positive().max(10_000_000),
    parameters: z.record(z.string().max(60), parameterValue).default({}),
    /** Dies the customer already paid for, so they are not charged twice. */
    toolingAlreadyOwned: z.array(z.uuid()).max(50).default([]),
    /** What the customer calls it, in place of the template's name. For goods resold as bought. */
    name: z.string().trim().max(300).optional(),
    /** Take the material cost from this die line, redrawn at the line's own size. */
    dielineId: z.uuid().nullish(),
    operations: lineOperationsSchema.nullish(),
    discount: z.coerce.number().min(0).max(100).default(0),
  }),
]);

/** The currency of the quote the figures are for. The catalog's own is the base currency. */
const quoteCurrency = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Enter a 3-letter currency code')
  .optional();

export const resolveLinesSchema = z.object({
  currency: quoteCurrency,
  lines: z.array(resolveLineSchema).min(1, 'Add at least one line').max(100),
});

export const priceBreaksSchema = z.object({
  currency: quoteCurrency,
  parameters: z.record(z.string().max(60), parameterValue).default({}),
  quantities: z
    .array(z.coerce.number().int().positive().max(10_000_000))
    .min(1, 'Give at least one quantity')
    .max(12),
  toolingAlreadyOwned: z.array(z.uuid()).max(50).default([]),
  dielineId: z.uuid().nullish(),
  operations: lineOperationsSchema.nullish(),
});

/* ------------------------------------------------------------------ *
 * Quick costing on a typed line
 * ------------------------------------------------------------------ */

export const tradeInputSchema = z.object({
  supplierId: z.uuid().nullish(),
  supplierName: z.string().trim().max(200).nullish(),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'Enter a 3-letter currency code')
    .nullish(),
  unitPrice: z.coerce.number().positive('Enter what the supplier charges for one').max(100_000_000),
  priceBreaks: z
    .array(
      z.object({
        fromQuantity: z.coerce.number().positive('Enter the quantity this price starts at').max(10_000_000),
        unitPrice: z.coerce.number().positive("Enter the supplier's price at this quantity").max(100_000_000),
      }),
    )
    .max(20)
    .optional(),
  minimumOrder: z.coerce.number().positive().max(10_000_000).nullish(),
  freight: z.coerce.number().min(0).max(100_000_000).nullish(),
  dutyPct: fraction.nullish(),
});

export const quickCostInputSchema = z.object({
  materials: z
    .array(
      z.object({
        materialId: z.uuid(),
        quantity: z.coerce.number().positive('Enter how much of the material the job uses').max(10_000_000),
      }),
    )
    .max(50)
    .default([]),
  hours: z
    .array(
      z.object({
        workCenterId: z.uuid(),
        hours: z.coerce.number().positive('Enter the hours').max(100_000),
        // Left out on costings saved before rows had it: see QUICK_COST_DEFAULT_PER.
        per: z.enum(['piece', 'job']).optional(),
      }),
    )
    .max(50)
    .default([]),
  boughtIn: z
    .array(
      z.object({
        description: z.string().trim().min(1, 'Say what is bought in').max(200),
        amount: z.coerce.number().positive('Enter what it costs you').max(100_000_000),
        per: z.enum(['piece', 'job']).optional(),
      }),
    )
    .max(50)
    .default([]),
  dielineId: z.uuid().nullish(),
  trade: tradeInputSchema.nullish(),
  operations: lineOperationsSchema.nullish(),
  overheadPct: fraction.default(0),
  costedForQuantity: z.coerce.number().positive().max(10_000_000).default(1),
});

export const quickCostPreviewSchema = z.object({
  currency: quoteCurrency,
  quickCost: quickCostInputSchema,
  quantity: z.coerce.number().positive().max(10_000_000),
  unitPrice: z.coerce.number().min(0).max(1_000_000_000).default(0),
  discount: z.coerce.number().min(0).max(100).default(0),
});

export const updateCostingPolicySchema = z.object({
  minMarginPct: fraction.optional(),
  maxDiscountPct: z.coerce.number().min(0).max(100).optional(),
  requireKnownCost: z.boolean().optional(),
  enforce: z.boolean().optional(),
  /** 0.1 = warn when a job's actual cost is 10% past its quoted cost. Up to 5 (500%). */
  overBudgetAlertPct: z.coerce.number().min(0).max(5).optional(),
  /** Typed by hand. To take the figure from the books, accept the suggestion instead. */
  defaultOverheadPct: fraction.optional(),
  overheadSuggestionHidden: z.boolean().optional(),
  /** Margin and overhead on goods bought and resold. Null: as for everything else. */
  tradeMarginPct: fraction.lt(1, 'A margin has to be under 100%').nullable().optional(),
  tradeOverheadPct: fraction.nullable().optional(),
  /** The billing schedule new quotes start with. */
  defaultBillingPreset: z.enum(BILLING_PRESET_KEYS).optional(),
});

const overheadMonths = z.coerce
  .number()
  .int()
  .min(OVERHEAD_MIN_MONTHS)
  .max(OVERHEAD_MAX_MONTHS)
  .default(OVERHEAD_DEFAULT_MONTHS);
const ledgerCode = z.string().trim().min(1).max(20);

/** `?months=6&exclude=6700,6500` — accounts the owner unticked. */
export const overheadSuggestionQuerySchema = z.object({
  months: overheadMonths,
  exclude: z
    .string()
    .max(1000)
    .optional()
    .transform((value) =>
      (value ?? '')
        .split(',')
        .map((code) => code.trim())
        .filter(Boolean),
    )
    .pipe(z.array(ledgerCode).max(100)),
});

/** The server works the rate out again; the browser only says which months and accounts. */
export const acceptOverheadSuggestionSchema = z.object({
  months: overheadMonths,
  excludeAccountCodes: z.array(ledgerCode).max(100).default([]),
});

export const catalogSearchSchema = z.object({
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  includeInactive: z.coerce.boolean().default(false),
});

/* ------------------------------------------------------------------ *
 * Inferred payload types — output side, after transforms
 * ------------------------------------------------------------------ */

export type CreateMaterialPayload = z.output<typeof createMaterialSchema>;
export type UpdateMaterialPayload = z.output<typeof updateMaterialSchema>;
export type CreateWorkCenterPayload = z.output<typeof createWorkCenterSchema>;
export type UpdateWorkCenterPayload = z.output<typeof updateWorkCenterSchema>;
export type CreateToolingPayload = z.output<typeof createToolingSchema>;
export type UpdateToolingPayload = z.output<typeof updateToolingSchema>;
export type CreateCatalogItemPayload = z.output<typeof createCatalogItemSchema>;
export type UpdateCatalogItemPayload = z.output<typeof updateCatalogItemSchema>;
export type CreateProductTemplatePayload = z.output<typeof createProductTemplateSchema>;
export type UpdateProductTemplatePayload = z.output<typeof updateProductTemplateSchema>;
export type ResolveLineInput = z.output<typeof resolveLineSchema>;
export type ResolveLinesPayload = z.output<typeof resolveLinesSchema>;
export type PriceBreaksPayload = z.output<typeof priceBreaksSchema>;
export type CatalogSearchPayload = z.output<typeof catalogSearchSchema>;
export type UpdateCostingPolicyPayload = z.output<typeof updateCostingPolicySchema>;
export type OverheadSuggestionQuery = z.output<typeof overheadSuggestionQuerySchema>;
export type AcceptOverheadSuggestionPayload = z.input<typeof acceptOverheadSuggestionSchema>;
export type QuickCostInputPayload = z.output<typeof quickCostInputSchema>;
export type QuickCostPreviewPayload = z.output<typeof quickCostPreviewSchema>;
