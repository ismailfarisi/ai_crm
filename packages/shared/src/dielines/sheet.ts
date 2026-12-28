import { boundsOf, translate, type Bounds, type Path } from './geometry';
import type { DielineDrawing, DielineLine, DielinePart } from './types';

/**
 * What the files share: the layers, their colours, and how the pieces are set
 * out side by side at full size.
 */

export interface LayerInfo {
  /** Layer and spot colour name, the same in every file. */
  name: string;
  label: string;
  /** Screen and PDF stand-in colour. */
  rgb: [number, number, number];
  cmyk: [number, number, number, number];
  /** AutoCAD colour index. */
  aci: number;
  dash: number[];
  /** What the die maker does with it. */
  meaning: string;
}

export const LAYERS: Record<DielineLine, LayerInfo> = {
  cut: { name: 'CUT', label: 'Cut', rgb: [220, 38, 38], cmyk: [0, 1, 1, 0], aci: 1, dash: [], meaning: 'Cut through' },
  crease: { name: 'CREASE', label: 'Crease', rgb: [37, 99, 235], cmyk: [1, 0.5, 0, 0], aci: 5, dash: [4, 2], meaning: 'Crease, do not cut' },
  half_cut: { name: 'HALF_CUT', label: 'Half cut', rgb: [147, 51, 234], cmyk: [0.5, 0.9, 0, 0], aci: 6, dash: [6, 2, 1, 2], meaning: 'Cut half way through' },
  v_groove: { name: 'V_GROOVE', label: 'V-groove', rgb: [13, 148, 136], cmyk: [1, 0, 0.5, 0.1], aci: 4, dash: [8, 2], meaning: 'V-groove on the inside' },
  perforation: { name: 'PERFORATION', label: 'Perforation', rgb: [234, 88, 12], cmyk: [0, 0.7, 1, 0], aci: 30, dash: [2, 2], meaning: 'Perforate' },
  fold_guide: { name: 'FOLD_GUIDE', label: 'Fold guide', rgb: [100, 116, 139], cmyk: [0, 0, 0, 0.5], aci: 8, dash: [1, 2], meaning: 'Where it folds or is stuck. Do not cut or crease' },
  magnet: { name: 'MAGNET', label: 'Magnet recess', rgb: [202, 138, 4], cmyk: [0, 0.3, 1, 0.1], aci: 40, dash: [], meaning: 'Recess for a magnet, not cut through' },
  bleed: { name: 'BLEED', label: 'Bleed', rgb: [22, 163, 74], cmyk: [0.8, 0, 1, 0], aci: 3, dash: [3, 3], meaning: 'Print runs to here' },
  glue: { name: 'GLUE', label: 'Glue area', rgb: [217, 70, 239], cmyk: [0.2, 0.8, 0, 0], aci: 200, dash: [1, 1], meaning: 'Keep free of varnish and film' },
};

export const LINE_ORDER = Object.keys(LAYERS) as DielineLine[];

/** Every line of a part, with its layer. */
export function linesOf(part: DielinePart): { line: DielineLine; path: Path }[] {
  return [
    ...part.bleed.map((path) => ({ line: 'bleed' as const, path })),
    ...part.glue.map((path) => ({ line: 'glue' as const, path })),
    ...part.folds,
    ...part.magnets.map((path) => ({ line: 'magnet' as const, path })),
    { line: 'cut' as const, path: part.outline },
    ...part.holes.map((path) => ({ line: 'cut' as const, path })),
    ...part.slits.map((path) => ({ line: 'cut' as const, path })),
  ];
}

export const partBounds = (part: DielinePart): Bounds => boundsOf(part.outline, ...part.bleed);

export interface PlacedPart {
  part: DielinePart;
  dx: number;
  dy: number;
}

/** Set the pieces out in rows, none touching, in the order they are listed. */
export function layOut(parts: DielinePart[], gap = 40): { placed: PlacedPart[]; width: number; height: number } {
  const boxes = parts.map((part) => ({ part, b: partBounds(part) }));
  const widest = Math.max(...boxes.map(({ b }) => b.maxX - b.minX), 0);
  const area = boxes.reduce((s, { b }) => s + (b.maxX - b.minX + gap) * (b.maxY - b.minY + gap), 0);
  const limit = Math.max(widest, Math.sqrt(area) * 1.4);
  const placed: PlacedPart[] = [];
  let x = 0;
  let rowTop = 0;
  let rowHeight = 0;
  let width = 0;
  for (const { part, b } of boxes) {
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    if (x > 0 && x + w > limit) {
      rowTop -= rowHeight + gap;
      x = 0;
      rowHeight = 0;
    }
    placed.push({ part, dx: x - b.minX, dy: rowTop - h - b.minY });
    x += w + gap;
    width = Math.max(width, x - gap);
    rowHeight = Math.max(rowHeight, h);
  }
  const height = -(rowTop - rowHeight);
  return { placed: placed.map((p) => ({ ...p, dy: p.dy + height })), width, height };
}

export const movedLines = (p: PlacedPart) =>
  linesOf(p.part).map((l) => ({ line: l.line, path: translate(l.path, p.dx, p.dy) }));

export const usedLines = (parts: DielinePart[]): DielineLine[] => {
  const used = new Set(parts.flatMap((p) => linesOf(p).map((l) => l.line)));
  return LINE_ORDER.filter((l) => used.has(l));
};

/** What a person still has to confirm, whatever the checks say. Goes on every file. */
export function dieMakerChecklist(drawing: DielineDrawing): string[] {
  const has = (line: DielineLine) => drawing.parts.some((p) => linesOf(p).some((l) => l.line === line));
  const list = [
    'Measure the real board and covering and redraw if they differ from the thickness shown.',
    'Set crease and knife widths for the board, and add nicks and ejection rubber.',
    'Choose the grain direction and lay the pieces out on the sheet.',
    'Make a white sample with the product in it before cutting the run.',
  ];
  if (has('v_groove')) list.push('Set the V-groove depth on a scrap of the same board.');
  if (has('magnet')) list.push('Check the magnets attract, and that their recesses do not show through the covering.');
  if (drawing.parts.some((p) => p.group === 'covering')) list.push('Check the turned corners of the covering by hand: thick coverings may need more cut away.');
  return list;
}

export type ExportState = 'draft' | 'approved';
export const DRAFT_NOTE = 'DRAFT, not approved for cutting';

/** Keep notes to characters every font and CAD program has. */
export const plain = (s: string): string =>
  s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00d7/g, 'x')
    .replace(/[^\x20-\x7e]/g, '?');
