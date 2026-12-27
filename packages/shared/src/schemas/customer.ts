import { z } from 'zod';
import { documentLanguageSchema } from '../templates/document-language';
import { LEGAL_ID_TYPES } from '../einvoicing/pint-ae';
import { countryCodeField } from './country';
import { applyUaeParty, emirateField, vatStatusField } from './vat';

/**
 * Optional text fields normalise blank input to `null` so the database holds one
 * representation of "not set" rather than three. See `contact.ts` for the same
 * helper and the reasoning behind accepting `null` as input too.
 */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v == null || v === '' ? null : v));

const legalIdTypeField = z
  .enum(LEGAL_ID_TYPES)
  .nullish()
  .transform((v) => v ?? null);

/** ISO 4217 currency code, uppercased and blank-normalised. */
const currency = z
  .string()
  .trim()
  .toUpperCase()
  .max(3)
  .nullish()
  .transform((v) => (v == null || v === '' ? null : v))
  .refine((v) => v === null || /^[A-Z]{3}$/.test(v), 'Enter a 3-letter currency code (e.g. USD)');

/** Payment terms in days; blank means "not set", coerced to an integer. */
const paymentTermsDays = z
  .coerce
  .number()
  .int()
  .min(0)
  .max(365)
  .nullish()
  .transform((v) => (v == null || Number.isNaN(v) ? null : v));

export const createCustomerSchema = z
  .object({
  companyName: z.string().trim().min(1, 'Company name is required').max(120),
  contactName: optionalText(120),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(255)
    .nullish()
    .transform((v) => (v == null || v === '' ? null : v))
    .refine((v) => v === null || z.email().safeParse(v).success, 'Enter a valid email address'),
  phone: optionalText(40),
  companyNameAr: optionalText(120).optional(),
  addressLine1: optionalText(160),
  addressLine2: optionalText(160),
  city: optionalText(80),
  postalCode: optionalText(20),
  addressAr: optionalText(500).optional(),
  country: countryCodeField,
  taxId: optionalText(40),
  emirate: emirateField,
  vatStatus: vatStatusField,
  legalIdType: legalIdTypeField.optional(),
  legalId: optionalText(60).optional(),
  legalIdAuthority: optionalText(120).optional(),
  // Left empty, the API uses the organisation's own currency, not USD.
  currency,
  paymentTermsDays: paymentTermsDays.default(30),
  // Null: documents use the template's language.
  documentLanguage: documentLanguageSchema.nullish(),
  notes: optionalText(5000),
})
  .transform(applyUaeParty);

/**
 * The create schema applies `currency`/`paymentTermsDays` defaults; on a PATCH
 * those must not fire when the field is omitted, or they would reset existing
 * values. So the update schema is defined from the same field shapes without
 * the defaults.
 */
export const updateCustomerSchema = z
  .object({
  companyName: z.string().trim().min(1, 'Company name is required').max(120).optional(),
  contactName: optionalText(120).optional(),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(255)
    .nullish()
    .transform((v) => (v == null || v === '' ? null : v))
    .refine((v) => v === null || z.email().safeParse(v).success, 'Enter a valid email address')
    .optional(),
  phone: optionalText(40).optional(),
  companyNameAr: optionalText(120).optional(),
  addressLine1: optionalText(160).optional(),
  addressLine2: optionalText(160).optional(),
  city: optionalText(80).optional(),
  postalCode: optionalText(20).optional(),
  addressAr: optionalText(500).optional(),
  country: countryCodeField.optional(),
  taxId: optionalText(40).optional(),
  emirate: emirateField.optional(),
  vatStatus: vatStatusField.optional(),
  legalIdType: legalIdTypeField.optional(),
  legalId: optionalText(60).optional(),
  legalIdAuthority: optionalText(120).optional(),
  currency: currency.optional(),
  paymentTermsDays: paymentTermsDays.optional(),
  documentLanguage: documentLanguageSchema.nullish().optional(),
  notes: optionalText(5000).optional(),
})
  .transform(applyUaeParty);

export const customerQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(200).optional(),
  sortBy: z
    .enum(['createdAt', 'updatedAt', 'companyName', 'contactName', 'city', 'country', 'currency'])
    .default('createdAt'),
  sortOrder: z.enum(['ASC', 'DESC']).default('DESC'),
});

/** What a form or caller may supply (blank strings and undefined allowed). */
export type CreateCustomerInput = z.input<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.input<typeof updateCustomerSchema>;
export type CustomerQuery = z.input<typeof customerQuerySchema>;

/** What the schema produces, and what actually goes over the wire. */
export type CreateCustomerPayload = z.output<typeof createCustomerSchema>;
export type UpdateCustomerPayload = z.output<typeof updateCustomerSchema>;

/**
 * Customer address as it prints in a document's "bill to" block — one line
 * per row, undefined when the customer carries no address at all.
 */
export function formatCustomerAddress(
  customer: Pick<
    CreateCustomerPayload,
    'addressLine1' | 'addressLine2' | 'city' | 'postalCode' | 'country'
  >,
): string | undefined {
  const lines = [
    [customer.addressLine1, customer.addressLine2]
      .filter(Boolean)
      .join(', ') || null,
    [customer.city, customer.postalCode].filter(Boolean).join(', ') || null,
    customer.country,
  ]
    .map((line) => (line ?? '').trim())
    .filter((line) => line.length > 0);
  return lines.length ? lines.join('\n') : undefined;
}
