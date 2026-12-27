import { z } from 'zod';
import {
  CREDIT_REASON_CODES,
  LEGAL_ID_TYPES,
  type CreditReasonCode,
  type EInvoiceDocumentType,
  type EInvoiceProblem,
  type LegalIdType,
} from './pint-ae';
import { isIsoDate } from '../tax/uae';

/**
 * Where a document stands with the Accredited Service Provider (ASP). Recorded
 * by a person for now: Kerf makes the file, and someone uploads it.
 */
export const E_INVOICE_STATUSES = ['READY', 'SENT', 'ACCEPTED', 'REJECTED'] as const;
export type EInvoiceStatus = (typeof E_INVOICE_STATUSES)[number];

/**
 * What a status can move to. SENT can go back to READY because a person marks
 * it and can mark it by mistake; ACCEPTED is final, and a rejected document
 * comes back through being prepared again.
 */
export const E_INVOICE_TRANSITIONS: Record<EInvoiceStatus, readonly EInvoiceStatus[]> = {
  READY: ['SENT'],
  SENT: ['ACCEPTED', 'REJECTED', 'READY'],
  ACCEPTED: [],
  REJECTED: [],
};

/** Once it is with the provider the invoice stands; only a credit note undoes it. */
export const eInvoiceIsOut = (status: EInvoiceStatus | null | undefined): boolean =>
  status === 'SENT' || status === 'ACCEPTED';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v == null || v === '' ? null : v));

export const eInvoiceSettingsSchema = z.object({
  /** The kind of document the company's registration number comes from. */
  legalIdType: z.enum(LEGAL_ID_TYPES),
  legalIdAuthority: optionalText(120),
  /** The day this company starts e-invoicing: earlier documents are not listed. */
  startDate: z.string().refine(isIsoDate, 'Enter the date you start e-invoicing'),
  providerName: optionalText(120),
});
export type EInvoiceSettingsPayload = z.output<typeof eInvoiceSettingsSchema>;
export type EInvoiceSettingsDto = EInvoiceSettingsPayload;

export const E_INVOICE_DOCUMENT_TYPES = ['INVOICE', 'CREDIT_NOTE'] as const satisfies readonly EInvoiceDocumentType[];

export const prepareEInvoiceSchema = z.object({
  documentType: z.enum(E_INVOICE_DOCUMENT_TYPES),
  documentId: z.uuid(),
  creditReason: z.enum(CREDIT_REASON_CODES).nullish(),
});
export type PrepareEInvoicePayload = z.output<typeof prepareEInvoiceSchema>;

export const eInvoiceStatusSchema = z
  .object({
    status: z.enum(E_INVOICE_STATUSES),
    reference: optionalText(120),
    message: optionalText(1000),
  })
  .refine((v) => v.status !== 'REJECTED' || v.message, {
    path: ['message'],
    message: 'Say why the provider rejected it',
  });
export type EInvoiceStatusPayload = z.output<typeof eInvoiceStatusSchema>;

export interface EInvoiceDto {
  id: string;
  documentType: EInvoiceDocumentType;
  documentId: string;
  documentNumber: string;
  status: EInvoiceStatus;
  creditReason: CreditReasonCode | null;
  /** The provider's own number for it. */
  reference: string | null;
  /** Why it was rejected, or a note. */
  message: string | null;
  sentAt: string | null;
  updatedAt: string;
}

/** One document's e-invoice: the record if prepared, else what is missing. */
export interface EInvoiceStateDto {
  /** False outside the UAE: the screens show nothing at all. */
  applies: boolean;
  eInvoice: EInvoiceDto | null;
  problems: EInvoiceProblem[];
  warnings: string[];
}

/** An issued document since the start date, and where it stands. */
export interface EInvoiceListItemDto {
  documentType: EInvoiceDocumentType;
  documentId: string;
  documentNumber: string;
  invoiceId: string;
  customerName: string;
  currency: string;
  amount: number;
  issuedAt: string;
  status: EInvoiceStatus | null;
}

/** What a customer is legally registered as; printed on an e-invoice. */
export interface LegalIdFields {
  legalIdType: LegalIdType | null;
  legalId: string | null;
  legalIdAuthority: string | null;
}
