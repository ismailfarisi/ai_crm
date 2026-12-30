/**
 * What a die line is cut from. A thickness changes every measurement of the
 * drawing, so it is always a number the shop can replace with the caliper of
 * the board it really has.
 */

export const DIELINE_BOARDS = [
  'greyboard',
  'paperboard',
  'e_flute',
  'b_flute',
  'c_flute',
  'art_paper',
  'kraft_paper',
  'mdf',
  'eva_foam',
] as const;
export type DielineBoard = (typeof DIELINE_BOARDS)[number];

export interface BoardInfo {
  label: string;
  thicknessMm: number;
  /** How far colour has to run past the cut. */
  bleedMm: number;
  minMm: number;
  maxMm: number;
}

/**
 * Usual calipers: E flute 1.6, B 3.2, C 4.0, 350 gsm folding board about 0.5,
 * rigid boxes in 2 mm greyboard. Bleed is 3 mm on board and paper and 8 mm on
 * corrugated, where the print moves more against the die.
 */
export const BOARD_INFO: Record<DielineBoard, BoardInfo> = {
  greyboard: { label: 'Greyboard', thicknessMm: 2, bleedMm: 3, minMm: 0.8, maxMm: 5 },
  paperboard: { label: 'Folding board', thicknessMm: 0.5, bleedMm: 3, minMm: 0.2, maxMm: 1.2 },
  e_flute: { label: 'E-flute corrugated', thicknessMm: 1.6, bleedMm: 8, minMm: 1, maxMm: 2.2 },
  b_flute: { label: 'B-flute corrugated', thicknessMm: 3.2, bleedMm: 8, minMm: 2.4, maxMm: 3.6 },
  c_flute: { label: 'C-flute corrugated', thicknessMm: 4, bleedMm: 8, minMm: 3.4, maxMm: 5 },
  art_paper: { label: 'Art paper', thicknessMm: 0.2, bleedMm: 3, minMm: 0.08, maxMm: 0.5 },
  kraft_paper: { label: 'Kraft paper', thicknessMm: 0.2, bleedMm: 3, minMm: 0.08, maxMm: 0.5 },
  mdf: { label: 'MDF', thicknessMm: 3, bleedMm: 3, minMm: 2, maxMm: 18 },
  eva_foam: { label: 'EVA foam', thicknessMm: 20, bleedMm: 0, minMm: 2, maxMm: 100 },
};

export const DIELINE_COVERINGS = [
  'none',
  'printed_paper',
  'specialty_paper',
  'pu_leather',
  'fabric',
] as const;
export type DielineCovering = (typeof DIELINE_COVERINGS)[number];

export const COVERING_INFO: Record<DielineCovering, { label: string; thicknessMm: number; turnInMm: number }> = {
  none: { label: 'No covering', thicknessMm: 0, turnInMm: 0 },
  printed_paper: { label: 'Printed art paper', thicknessMm: 0.2, turnInMm: 15 },
  specialty_paper: { label: 'Specialty paper', thicknessMm: 0.25, turnInMm: 15 },
  pu_leather: { label: 'PU leather', thicknessMm: 1, turnInMm: 18 },
  fabric: { label: 'Fabric or velvet', thicknessMm: 0.6, turnInMm: 18 },
};

/** What the inside of a box, or the top of its insert, is covered in. */
export const DIELINE_LININGS = ['paper', 'fabric', 'pu_leather'] as const;
export type DielineLining = (typeof DIELINE_LININGS)[number];

export const LINING_INFO: Record<DielineLining, { label: string; thicknessMm: number }> = {
  paper: { label: 'Lining paper', thicknessMm: 0.2 },
  fabric: { label: 'Velvet, satin or microfibre lining', thicknessMm: 0.6 },
  pu_leather: { label: 'PU leather lining', thicknessMm: 1 },
};
