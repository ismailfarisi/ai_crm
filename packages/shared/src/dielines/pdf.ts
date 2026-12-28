import { arcOf, edgesOf, pointOnArc, round, translate, type Path } from './geometry';
import { DRAFT_NOTE, LAYERS, LINE_ORDER, dieMakerChecklist, linesOf, partBounds, plain, usedLines, type ExportState } from './sheet';
import type { DielineDrawing, DielineLine, DielinePart } from './types';

/**
 * A PDF at exactly full size: one page per piece, cut to fit it, plus a cover
 * page with the parts list. Each kind of line is its own spot colour and its
 * own layer, the way prepress software expects to find a die line.
 *
 * Written out by hand because it is only lines and a little text, and because
 * general PDF libraries cannot write named spot colours.
 */
const PT = 72 / 25.4;

export function dielinePdf(drawing: DielineDrawing, state: ExportState = 'draft', only?: string): Uint8Array {
  const parts = only ? drawing.parts.filter((p) => p.id === only) : drawing.parts;
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  const ref = (n: number) => `${n} 0 R`;
  const n = (v: number) => String(round(v, 4));
  const escape = (s: string) => plain(s).replace(/([\\()])/g, '\\$1');

  // 1 catalog, 2 page tree, 3 and 4 fonts, then a spot colour and a layer per kind of line.
  add('');
  add('');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const spot = new Map<DielineLine, number>();
  const layer = new Map<DielineLine, number>();
  for (const l of LINE_ORDER) {
    const info = LAYERS[l];
    add(
      `[/Separation /${info.name} /DeviceCMYK << /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [${info.cmyk.join(' ')}] /N 1 >>]`,
    );
    spot.set(l, objects.length);
    add(`<< /Type /OCG /Name (${info.name}) >>`);
    layer.set(l, objects.length);
  }
  add('<< /Type /OCG /Name (NOTES) >>');
  const notes = objects.length;
  const resources =
    `<< /Font << /F1 3 0 R /F2 4 0 R >> /ColorSpace << ${LINE_ORDER.map((l) => `/CS_${LAYERS[l].name} ${ref(spot.get(l) as number)}`).join(' ')} >> ` +
    `/Properties << ${LINE_ORDER.map((l) => `/OC_${LAYERS[l].name} ${ref(layer.get(l) as number)}`).join(' ')} /OC_NOTES ${ref(notes)} >> >>`;

  const pages: number[] = [];
  const page = (widthMm: number, heightMm: number, content: string, trim?: [number, number, number, number]) => {
    add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const stream = objects.length;
    const box = `[0 0 ${n(widthMm * PT)} ${n(heightMm * PT)}]`;
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox ${box}${trim ? ` /TrimBox [${trim.map((v) => n(v * PT)).join(' ')}]` : ''} /Resources ${resources} /Contents ${ref(stream)} >>`,
    );
    pages.push(objects.length);
  };

  const text = (x: number, y: number, size: number, body: string, bold = false) =>
    `BT /F${bold ? 2 : 1} ${n(size)} Tf ${n(x * PT)} ${n(y * PT)} Td (${escape(body)}) Tj ET\n`;
  const inNotes = (body: string) => `/OC /OC_NOTES BDC\n0 g\n${body}EMC\n`;

  // Cover page.
  const lines: string[] = [];
  let y = 277;
  const put = (size: number, body: string, bold = false, x = 20) => {
    for (const row of wrap(body, Math.floor((190 - x) / (size * 0.18)))) {
      lines.push(text(x, y, size, row, bold));
      y -= size * 0.5;
    }
  };
  put(18, drawing.title, true);
  y -= 2;
  put(11, `${drawing.styleLabel}. ${drawing.sizeLabel}.`);
  put(11, state === 'draft' ? DRAFT_NOTE : 'Approved in the CRM', true);
  put(11, 'Print at 100%, never "fit to page". Each piece is on its own page at full size.');
  y -= 5;
  put(12, 'Pieces for one box', true);
  for (const p of parts) put(9.5, `${p.name}: ${p.perBox} x ${p.material}, ${round(p.blankWidthMm, 1)} x ${round(p.blankHeightMm, 1)} mm`);
  y -= 5;
  put(12, 'Lines', true);
  const legend: string[] = [];
  for (const l of usedLines(parts)) {
    legend.push(stroke(l, { closed: false, points: [{ x: 20, y: y + 1.2 }, { x: 38, y: y + 1.2 }] }, 0, 0));
    lines.push(text(42, y, 9.5, `${LAYERS[l].name}: ${LAYERS[l].meaning}`));
    y -= 5;
  }
  y -= 4;
  put(12, 'Before cutting', true);
  for (const item of dieMakerChecklist(drawing)) put(9.5, `- ${item}`);
  if (drawing.assumptions.length && y > 60) {
    y -= 4;
    put(12, 'Assumed', true);
    for (const item of drawing.assumptions) if (y > 15) put(9.5, `- ${item}`);
  }
  page(210, 297, inNotes(lines.join('')) + legend.join(''));

  function stroke(l: DielineLine, path: Path, dx: number, dy: number): string {
    const info = LAYERS[l];
    const dash = info.dash.length ? `[${info.dash.map((v) => n(v * PT * 0.6)).join(' ')}] 0 d` : '[] 0 d';
    return `/OC /OC_${info.name} BDC\nq\n/CS_${info.name} CS 1 SCN 1 w ${dash}\n${pdfPath(path, dx, dy)}S\nQ\nEMC\n`;
  }

  const partPage = (part: DielinePart) => {
    const margin = 15;
    const foot = 14 + part.notes.length * 4.5;
    const b = partBounds(part);
    const dx = margin - b.minX;
    const dy = margin + foot - b.minY;
    const width = Math.max(b.maxX - b.minX + 2 * margin, 200);
    const height = b.maxY - b.minY + 2 * margin + foot;
    const body = linesOf(part).map((l) => stroke(l.line, l.path, dx, dy)).join('');
    let notesText = '';
    let row = foot + 6;
    notesText += text(margin, row, 9, `${drawing.title} | ${part.name}`, true);
    row -= 4.5;
    notesText += text(margin, row, 8, `${part.material} | cut size ${part.blankWidthMm} x ${part.blankHeightMm} mm | ${part.perBox} per box | ${state === 'draft' ? DRAFT_NOTE : 'Approved'}`);
    for (const note of part.notes) {
      row -= 4.5;
      notesText += text(margin, row, 7.5, note.slice(0, 170));
    }
    for (const l of part.labels) notesText += text(l.at.x + dx - plain(l.text).length * 0.75, l.at.y + dy, 8, l.text);
    page(width, height, body + inNotes(notesText), [
      margin + (0 - b.minX),
      margin + foot + (0 - b.minY),
      margin + part.blankWidthMm - b.minX,
      margin + foot + part.blankHeightMm - b.minY,
    ]);
  };
  parts.forEach(partPage);

  const layers = [...LINE_ORDER.map((l) => layer.get(l) as number), notes].map(ref).join(' ');
  objects[0] = `<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [${layers}] /D << /Order [${layers}] /ON [${layers}] >> >> /ViewerPreferences << /PrintScaling /None >> >>`;
  objects[1] = `<< /Type /Pages /Kids [${pages.map(ref).join(' ')}] /Count ${pages.length} >>`;

  let file = '%PDF-1.6\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(file.length);
    file += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const start = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  // Everything above is plain ASCII, so characters and bytes are the same.
  return Uint8Array.from(file, (ch) => ch.charCodeAt(0));
}

function pdfPath(path: Path, dx: number, dy: number): string {
  const p = translate(path, dx, dy);
  const n = (v: number) => String(round(v * PT, 4));
  const edges = edgesOf(p);
  if (!edges.length) return '';
  let out = `${n(edges[0].a.x)} ${n(edges[0].a.y)} m\n`;
  for (const e of edges) {
    if (!e.bulge) {
      out += `${n(e.b.x)} ${n(e.b.y)} l\n`;
      continue;
    }
    const arc = arcOf(e.a, e.b, e.bulge);
    const pieces = Math.ceil(Math.abs(arc.sweep) / (Math.PI / 4));
    const step = arc.sweep / pieces;
    const k = (4 / 3) * Math.tan(step / 4) * arc.radius;
    for (let i = 0; i < pieces; i++) {
      const a0 = arc.from + step * i;
      const a1 = a0 + step;
      const from = pointOnArc(arc, i / pieces);
      const to = i === pieces - 1 ? e.b : pointOnArc(arc, (i + 1) / pieces);
      out += `${n(from.x - k * Math.sin(a0))} ${n(from.y + k * Math.cos(a0))} ${n(to.x + k * Math.sin(a1))} ${n(to.y - k * Math.cos(a1))} ${n(to.x)} ${n(to.y)} c\n`;
    }
  }
  return p.closed ? `${out}h\n` : out;
}

function wrap(body: string, width: number): string[] {
  const rows: string[] = [];
  let row = '';
  for (const word of body.split(' ')) {
    if (row && row.length + word.length + 1 > width) {
      rows.push(row);
      row = word;
    } else row = row ? `${row} ${word}` : word;
  }
  if (row) rows.push(row);
  return rows;
}
