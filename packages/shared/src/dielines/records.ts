import { z } from 'zod';
import { nestBlankOnSheet } from '../costing/nesting';
import { SHEET_MM } from './pieces';
import { dielineSpecSchema, type DielineSpec, type DielineStyle } from './spec';
import type { DielineCheck, DielineDrawing, DielinePartGroup } from './types';

export const DIELINE_STATUSES = ['DRAFT', 'APPROVED'] as const;
export type DielineStatus = (typeof DIELINE_STATUSES)[number];

export const DIELINE_SOURCES = ['REQUEST', 'QUOTE', 'MANUAL'] as const;
/** Read by the AI from a request, taken from a costed quote line, or typed in. */
export type DielineSource = (typeof DIELINE_SOURCES)[number];

export const DIELINE_FORMATS = ['dxf', 'pdf', 'svg'] as const;
export type DielineFormat = (typeof DIELINE_FORMATS)[number];

export const DIELINE_REQUEST_MAX = 12_000;

/** Reading a request. A file can go with it, so the text may be empty when there is one. */
export const readDielineSchema = z.object({
  request: z.string().trim().max(DIELINE_REQUEST_MAX).default(''),
  quoteId: z.string().uuid().nullish(),
});
export type ReadDielinePayload = z.infer<typeof readDielineSchema>;

export const createDielineSchema = z.object({ spec: dielineSpecSchema, quoteId: z.string().uuid().nullish() });
export type CreateDielinePayload = z.infer<typeof createDielineSchema>;

export const updateDielineSchema = z.object({ spec: dielineSpecSchema });
export type UpdateDielinePayload = z.infer<typeof updateDielineSchema>;

export const changeDielineSchema = z.object({ change: z.string().trim().min(3).max(2000) });
export type ChangeDielinePayload = z.infer<typeof changeDielineSchema>;

/** An approval names the revision that was looked at, so it can never land on a newer one. */
export const approveDielineSchema = z.object({
  revision: z.number().int().min(1),
  /** Needed when a size was not in the request in so many words. */
  sizesConfirmed: z.boolean().default(false),
});
export type ApproveDielinePayload = z.infer<typeof approveDielineSchema>;

export const dielineFromQuoteLineSchema = z.object({ quoteId: z.string().uuid(), lineId: z.string().min(1).max(80) });
export type DielineFromQuoteLinePayload = z.infer<typeof dielineFromQuoteLineSchema>;

export interface DielineListItemDto {
  id: string;
  number: string;
  title: string;
  style: DielineStyle;
  status: DielineStatus;
  source: DielineSource;
  sizeLabel: string;
  /** True when every check passed and nothing is missing. */
  ready: boolean;
  quoteId: string | null;
  quoteNumber: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DielineDto extends DielineListItemDto {
  /** Goes up with every change, so an approval is of one drawing and no other. */
  revision: number;
  spec: DielineSpec;
  /** What the spec draws. Once approved it is the drawing that was approved, kept as it was. */
  drawing: DielineDrawing;
  request: string | null;
  notCovered: string[];
  /** Sizes the request does not give in so many words. */
  unconfirmedSizes: string[];
  approvedBy: string | null;
  approvedAt: string | null;
}

/** A description the AI has changed as asked, for a person to look at and save. */
export interface DielineProposalDto {
  spec: DielineSpec;
  notCovered: string[];
}

/** One piece's flat size, and how it sits on a common sheet: what the board is bought by. */
export interface DielineBlank {
  partId: string;
  name: string;
  group: DielinePartGroup;
  material: string;
  perBox: number;
  widthMm: number;
  heightMm: number;
  /** Pieces on a 1000 x 700 mm sheet with 3 mm between them; 0 when it does not fit. */
  perSheet: number;
}

export const dielineBlanks = (drawing: DielineDrawing): DielineBlank[] =>
  drawing.parts.map((p) => ({
    partId: p.id,
    name: p.name,
    group: p.group,
    material: p.material,
    perBox: p.perBox,
    widthMm: Math.round(p.blankWidthMm * 10) / 10,
    heightMm: Math.round(p.blankHeightMm * 10) / 10,
    perSheet: nestBlankOnSheet(p.blankWidthMm, p.blankHeightMm, SHEET_MM.width, SHEET_MM.height, { gutterMm: 3 }).perSheet,
  }));

/** The checks a person should read first: what failed, then what to look at. */
export const dielineProblems = (checks: DielineCheck[]): DielineCheck[] => [
  ...checks.filter((c) => c.status === 'fail'),
  ...checks.filter((c) => c.status === 'warn'),
];

/** A file name that says what it is and that it is only a draft. */
export function dielineFilename(d: { number: string; title: string; status: DielineStatus; revision: number }, format: DielineFormat): string {
  const name = d.title
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 50)
    .toLowerCase();
  return [d.number, name, `r${d.revision}`, d.status === 'DRAFT' ? 'DRAFT' : 'approved'].filter(Boolean).join('-') + `.${format}`;
}
