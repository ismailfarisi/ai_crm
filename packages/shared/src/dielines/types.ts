import type { Path, Point } from './geometry';
import type { FoldLine } from './net';

export type DielinePartGroup = 'carton' | 'board' | 'covering' | 'insert';

/** What a line on the drawing means to the die maker. Each is its own layer and its own spot colour. */
export type DielineLine = 'cut' | FoldLine | 'magnet' | 'bleed' | 'glue';

export interface DielinePart {
  id: string;
  name: string;
  group: DielinePartGroup;
  material: string;
  thicknessMm: number;
  /** How many of this piece one box takes. */
  perBox: number;
  /** The closed outside cut. */
  outline: Path;
  /** Closed inside cuts: windows, pockets, slots. */
  holes: Path[];
  /** Open cuts: slits and relief cuts. */
  slits: Path[];
  folds: { line: FoldLine; path: Path }[];
  /** Recesses for magnets, on their own layer because they are not cut through. */
  magnets: Path[];
  /** How far colour runs past the cut; empty on pieces that are not printed or covered. */
  bleed: Path[];
  /** Areas to leave free of varnish and film. */
  glue: Path[];
  labels: { text: string; at: Point }[];
  notes: string[];
  blankWidthMm: number;
  blankHeightMm: number;
}

export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface DielineCheck {
  id: string;
  status: CheckStatus;
  /** One sentence a packaging person can act on. */
  message: string;
  partId?: string;
}

export interface DielineDrawing {
  title: string;
  /** The style in words, such as "Rigid lid and base box". */
  styleLabel: string;
  sizeLabel: string;
  parts: DielinePart[];
  checks: DielineCheck[];
  /** Choices the drawing made because the description left them open. */
  assumptions: string[];
  /** True when nothing failed, so it may be sent on. */
  ok: boolean;
  insideMm: { length: number; width: number; height: number } | null;
  outsideMm: { length: number; width: number; height: number } | null;
}
