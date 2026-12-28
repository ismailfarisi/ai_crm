import { edgesOf, round, type Path } from './geometry';
import { DRAFT_NOTE, LAYERS, LINE_ORDER, dieMakerChecklist, layOut, movedLines, partBounds, plain, type ExportState } from './sheet';
import type { DielineDrawing } from './types';

/**
 * AutoCAD 2000 DXF in millimetres at full size, one layer per kind of line.
 * Outlines go out as closed polylines with true arcs, so a cutting table or a
 * laser gets one continuous path instead of loose segments.
 */
export function dielineDxf(drawing: DielineDrawing, state: ExportState = 'draft', only?: string): string {
  const parts = only ? drawing.parts.filter((p) => p.id === only) : drawing.parts;
  const { placed, width, height } = layOut(parts, 40);
  const out: string[] = [];
  const w = (code: number, value: string | number) => {
    out.push(String(code), typeof value === 'number' && !Number.isInteger(value) ? String(round(value, 6)) : String(value));
  };
  let next = 0x100;
  const handle = () => (next++).toString(16).toUpperCase();

  const section = (name: string, body: () => void) => {
    w(0, 'SECTION');
    w(2, name);
    body();
    w(0, 'ENDSEC');
  };
  const table = (name: string, id: string, count: number, body: () => void) => {
    w(0, 'TABLE');
    w(2, name);
    w(5, id);
    w(330, '0');
    w(100, 'AcDbSymbolTable');
    w(70, count);
    body();
    w(0, 'ENDTAB');
  };
  const record = (type: string, owner: string, id: string, sub: string, name: string, flags = 0) => {
    w(0, type);
    w(type === 'DIMSTYLE' ? 105 : 5, id);
    w(330, owner);
    w(100, 'AcDbSymbolTableRecord');
    w(100, sub);
    w(2, name);
    w(70, flags);
  };

  const names = [...LINE_ORDER.map((l) => LAYERS[l].name), 'NOTES'];
  section('HEADER', () => {
    w(9, '$ACADVER');
    w(1, 'AC1015');
    w(9, '$INSUNITS');
    w(70, 4);
    w(9, '$MEASUREMENT');
    w(70, 1);
    w(9, '$EXTMIN');
    w(10, 0);
    w(20, 0);
    w(30, 0);
    w(9, '$EXTMAX');
    w(10, width);
    w(20, height);
    w(30, 0);
    w(9, '$HANDSEED');
    w(5, 'FFFFF');
  });
  section('CLASSES', () => {});
  section('TABLES', () => {
    table('VPORT', '8', 1, () => {
      record('VPORT', '8', handle(), 'AcDbViewportTableRecord', '*Active');
      for (const [c, v] of [[10, 0], [20, 0], [11, 1], [21, 1], [12, width / 2], [22, height / 2], [13, 0], [23, 0], [14, 10], [24, 10], [15, 10], [25, 10], [16, 0], [26, 0], [36, 1], [17, 0], [27, 0], [37, 0], [40, height * 1.1], [41, 1.5], [42, 50], [43, 0], [44, 0], [50, 0], [51, 0], [71, 0], [72, 100], [73, 1], [74, 3], [75, 0], [76, 0], [77, 0], [78, 0]]) w(c, v);
    });
    table('LTYPE', '5', 3, () => {
      for (const name of ['ByBlock', 'ByLayer', 'Continuous']) {
        record('LTYPE', '5', handle(), 'AcDbLinetypeTableRecord', name);
        w(3, '');
        w(72, 65);
        w(73, 0);
        w(40, 0);
      }
    });
    table('LAYER', '2', names.length + 1, () => {
      const layer = (name: string, colour: number) => {
        record('LAYER', '2', handle(), 'AcDbLayerTableRecord', name);
        w(62, colour);
        w(6, 'Continuous');
        w(370, -3);
        w(390, 'F');
      };
      layer('0', 7);
      for (const l of LINE_ORDER) layer(LAYERS[l].name, LAYERS[l].aci);
      layer('NOTES', 7);
    });
    table('STYLE', '3', 1, () => {
      record('STYLE', '3', handle(), 'AcDbTextStyleTableRecord', 'Standard');
      w(40, 0);
      w(41, 1);
      w(50, 0);
      w(71, 0);
      w(42, 2.5);
      w(3, 'txt');
      w(4, '');
    });
    table('VIEW', '6', 0, () => {});
    table('UCS', '7', 0, () => {});
    table('APPID', '9', 1, () => record('APPID', '9', handle(), 'AcDbRegAppTableRecord', 'ACAD'));
    table('DIMSTYLE', 'A', 1, () => {
      w(100, 'AcDbDimStyleTable');
      record('DIMSTYLE', 'A', handle(), 'AcDbDimStyleTableRecord', 'Standard');
    });
    table('BLOCK_RECORD', '1', 2, () => {
      for (const [name, id] of [['*Model_Space', '1F'], ['*Paper_Space', '1B']]) {
        w(0, 'BLOCK_RECORD');
        w(5, id);
        w(330, '1');
        w(100, 'AcDbSymbolTableRecord');
        w(100, 'AcDbBlockTableRecord');
        w(2, name);
      }
    });
  });
  section('BLOCKS', () => {
    for (const [name, owner] of [['*Model_Space', '1F'], ['*Paper_Space', '1B']]) {
      w(0, 'BLOCK');
      w(5, handle());
      w(330, owner);
      w(100, 'AcDbEntity');
      w(8, '0');
      w(100, 'AcDbBlockBegin');
      w(2, name);
      w(70, 0);
      w(10, 0);
      w(20, 0);
      w(30, 0);
      w(3, name);
      w(1, '');
      w(0, 'ENDBLK');
      w(5, handle());
      w(330, owner);
      w(100, 'AcDbEntity');
      w(8, '0');
      w(100, 'AcDbBlockEnd');
    }
  });

  const entity = (type: string, layer: string, sub: string) => {
    w(0, type);
    w(5, handle());
    w(330, '1F');
    w(100, 'AcDbEntity');
    w(8, layer);
    w(100, sub);
  };
  const path = (p: Path, layer: string) => {
    const edges = edgesOf(p);
    if (!p.closed && edges.length === 1 && !edges[0].bulge) {
      entity('LINE', layer, 'AcDbLine');
      w(10, edges[0].a.x);
      w(20, edges[0].a.y);
      w(30, 0);
      w(11, edges[0].b.x);
      w(21, edges[0].b.y);
      w(31, 0);
      return;
    }
    entity('LWPOLYLINE', layer, 'AcDbPolyline');
    w(90, p.points.length);
    w(70, p.closed ? 1 : 0);
    w(43, 0);
    for (const v of p.points) {
      w(10, v.x);
      w(20, v.y);
      if (v.bulge) w(42, v.bulge);
    }
  };
  const text = (x: number, y: number, size: number, body: string) => {
    entity('TEXT', 'NOTES', 'AcDbText');
    w(10, x);
    w(20, y);
    w(30, 0);
    w(40, size);
    w(1, plain(body));
    w(100, 'AcDbText');
  };

  section('ENTITIES', () => {
    for (const p of placed) {
      for (const l of movedLines(p)) path(l.path, LAYERS[l.line].name);
      const b = partBounds(p.part);
      text(b.minX + p.dx, b.minY + p.dy - 9, 5, `${p.part.name} | ${p.part.material} | ${p.part.blankWidthMm} x ${p.part.blankHeightMm} mm | ${p.part.perBox} per box`);
      for (const [i, note] of p.part.notes.entries()) text(b.minX + p.dx, b.minY + p.dy - 15 - i * 5, 3, note);
    }
    // A square of known size, so anyone opening the file can prove its scale.
    const y = height + 30;
    path({ closed: true, points: [{ x: 0, y }, { x: 100, y }, { x: 100, y: y + 100 }, { x: 0, y: y + 100 }] }, 'NOTES');
    text(5, y + 5, 5, 'This square is 100 x 100 mm');
    const lines = [
      drawing.title,
      `${drawing.styleLabel}, ${drawing.sizeLabel}`,
      state === 'draft' ? DRAFT_NOTE : 'Approved in the CRM',
      ...dieMakerChecklist(drawing),
    ];
    lines.forEach((l, i) => text(115, y + 92 - i * 10, i === 0 ? 8 : 5, l));
  });
  section('OBJECTS', () => {
    w(0, 'DICTIONARY');
    w(5, 'C');
    w(330, '0');
    w(100, 'AcDbDictionary');
    w(281, 1);
    w(3, 'ACAD_GROUP');
    w(350, 'D');
    w(3, 'ACAD_PLOTSTYLENAME');
    w(350, 'E');
    w(0, 'DICTIONARY');
    w(5, 'D');
    w(330, 'C');
    w(100, 'AcDbDictionary');
    w(281, 1);
    w(0, 'ACDBDICTIONARYWDFLT');
    w(5, 'E');
    w(330, 'C');
    w(100, 'AcDbDictionary');
    w(281, 1);
    w(3, 'Normal');
    w(350, 'F');
    w(100, 'AcDbDictionaryWithDefault');
    w(340, 'F');
    w(0, 'ACDBPLACEHOLDER');
    w(5, 'F');
    w(330, 'E');
  });
  w(0, 'EOF');
  return `${out.join('\r\n')}\r\n`;
}
