import { arcOf, edgesOf, round, type Path } from './geometry';
import { LAYERS, layOut, movedLines, partBounds, usedLines } from './sheet';
import type { DielineDrawing, DielineLine, DielinePart } from './types';

/** An SVG path in millimetres, y down. */
export function svgPath(path: Path, flipY: (y: number) => number): string {
  const n = (v: number) => String(round(v, 3));
  const edges = edgesOf(path);
  if (!edges.length) return '';
  let out = `M${n(edges[0].a.x)} ${n(flipY(edges[0].a.y))}`;
  for (const e of edges) {
    if (!e.bulge) {
      out += `L${n(e.b.x)} ${n(flipY(e.b.y))}`;
      continue;
    }
    const arc = arcOf(e.a, e.b, e.bulge);
    const large = Math.abs(arc.sweep) > Math.PI ? 1 : 0;
    // Turning the page over turns anticlockwise into clockwise.
    const sweep = arc.sweep > 0 ? 0 : 1;
    out += `A${n(arc.radius)} ${n(arc.radius)} 0 ${large} ${sweep} ${n(e.b.x)} ${n(flipY(e.b.y))}`;
  }
  return path.closed ? `${out}Z` : out;
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Millimetres between pieces on the sheet. */
const GAP = 40;

export interface SvgOptions {
  /** Leave out these layers. */
  hide?: DielineLine[];
  labels?: boolean;
  dimensions?: boolean;
  /** Line width in millimetres of the drawing. */
  stroke?: number;
}

function partSvg(part: DielinePart, dx: number, dy: number, height: number, o: Required<SvgOptions>, size: number): string {
  const flip = (y: number) => height - y;
  const s = o.stroke;
  const lines = movedLines({ part, dx, dy })
    .filter((l) => !o.hide.includes(l.line))
    .map(({ line, path }) => {
      const layer = LAYERS[line];
      const dash = layer.dash.length ? ` stroke-dasharray="${layer.dash.map((v) => round(v * s * 2.2, 2)).join(' ')}"` : '';
      const fill = line === 'cut' && path === undefined ? '' : 'none';
      return `<path class="dl-${line}" d="${svgPath(path, flip)}" fill="${fill}" stroke="rgb(${layer.rgb.join(',')})" stroke-width="${round(s, 3)}"${dash}/>`;
    });
  const b = partBounds(part);
  const wide = b.maxX - b.minX;
  // Smaller words under small pieces, so neighbours' names never run together.
  const fit = (body: string, room: number) => Math.max(0.3, Math.min(1, room / (body.length * size * 0.56)));
  const texts: string[] = [];
  const text = (x: number, y: number, body: string, k = 1, extra = '') =>
    texts.push(`<text x="${round(x, 2)}" y="${round(y, 2)}" font-size="${round(size * k, 2)}" text-anchor="middle" ${extra}fill="currentColor">${escape(body)}</text>`);
  if (o.labels) for (const l of part.labels) text(l.at.x + dx, flip(l.at.y + dy) + size * 0.35, l.text, 0.85 * fit(l.text, wide * 0.9), 'opacity="0.65" ');
  if (o.dimensions) {
    const caption = `${part.name}: ${round(part.blankWidthMm, 1)} x ${round(part.blankHeightMm, 1)} mm${part.perBox > 1 ? `, ${part.perBox} per box` : ''}`;
    text((b.minX + b.maxX) / 2 + dx, flip(b.minY + dy) + size * 1.5, caption, fit(caption, wide + GAP * 0.85));
  }
  return `<g data-part="${part.id}">${lines.join('')}${texts.join('')}</g>`;
}

/** The whole job on one page, for the screen. */
export function dielineSvg(drawing: DielineDrawing, options: SvgOptions = {}, only?: string): string {
  const parts = only ? drawing.parts.filter((p) => p.id === only) : drawing.parts;
  if (!parts.length) return '';
  const { placed, width, height } = layOut(parts, GAP);
  const big = Math.max(width, height);
  const size = Math.max(5, Math.min(22, big / 60));
  const o: Required<SvgOptions> = { hide: [], labels: true, dimensions: true, stroke: big / 900, ...options };
  const pad = size * 2.2;
  const box = `${round(-pad, 2)} ${round(-pad, 2)} ${round(width + 2 * pad, 2)} ${round(height + 2 * pad, 2)}`;
  const body = placed.map((p) => partSvg(p.part, p.dx, p.dy, height, o, size)).join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" width="${round(width + 2 * pad, 2)}mm" height="${round(height + 2 * pad, 2)}mm" ` +
    `font-family="Helvetica, Arial, sans-serif" role="img" aria-label="${escape(`Die line for ${drawing.title}: ${usedLines(parts).map((l) => LAYERS[l].label.toLowerCase()).join(', ')} lines`)}">${body}</svg>`
  );
}
