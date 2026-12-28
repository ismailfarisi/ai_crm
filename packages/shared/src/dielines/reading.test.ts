import { describe, expect, it } from 'vitest';
import { buildDieline } from './build';
import { DIELINE_EXAMPLES } from './examples';
import { DIELINE_READING_JSON_SCHEMA, DIELINE_READING_SYSTEM_PROMPT, describeProblems, lengthsIn, readDielineAnswer, sizesNotInText } from './reading';
import { DIELINE_STYLES, dielineSpecSchema, type DielineSpec } from './spec';

type Node = { type?: unknown; properties?: Record<string, Node>; required?: string[]; additionalProperties?: boolean; items?: Node; enum?: string[] };
const boxSchema = (DIELINE_READING_JSON_SCHEMA as Node).properties?.boxes.items as Node;

/** Fill the model's form in from a description, the way a model would: every field, with its "not stated" value. */
function asForm(schema: Node, value: unknown): unknown {
  if (schema.type === 'object') {
    const from = (value ?? {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, s]) => [k, asForm(s, from[k])]));
  }
  if (schema.type === 'array') return ((value ?? []) as unknown[]).map((v) => asForm(schema.items as Node, v));
  if (value !== null && value !== undefined) return value;
  if (schema.enum) return schema.enum.includes('not_stated') ? 'not_stated' : schema.enum.includes('none') ? 'none' : schema.enum.includes('plain') ? 'plain' : schema.enum[0];
  if (schema.type === 'boolean') return false;
  return schema.type === 'string' ? '' : 0;
}
const form = (spec: DielineSpec, not_covered: string[] = []) => asForm(boxSchema, { ...spec, not_covered });

describe('the form the model fills in', () => {
  it('has only required fields and no unions, which strict schemas limit', () => {
    const walk = (node: Node, path: string) => {
      expect(typeof node.type, path).toBe('string');
      if (node.type === 'object') {
        expect(node.additionalProperties, path).toBe(false);
        expect(node.required, path).toEqual(Object.keys(node.properties ?? {}));
        for (const [k, v] of Object.entries(node.properties ?? {})) walk(v, `${path}.${k}`);
      }
      if (node.type === 'array') walk(node.items as Node, `${path}[]`);
    };
    walk(DIELINE_READING_JSON_SCHEMA as Node, 'answer');
  });

  it('has a place for everything a description can say', () => {
    const asked = Object.keys(boxSchema.properties ?? {}).filter((k) => k !== 'not_covered').sort();
    expect(asked).toEqual(Object.keys(dielineSpecSchema.shape).sort());
  });

  it('explains every style', () => {
    for (const style of DIELINE_STYLES) expect(DIELINE_READING_SYSTEM_PROMPT).toContain(style);
  });

  it('reads back to the same box, for every example', () => {
    for (const { key, spec } of DIELINE_EXAMPLES) {
      const [reading] = readDielineAnswer({ boxes: [form(spec, ['A brass hinge.'])] });
      expect(reading.not_covered).toEqual(['A brass hinge.']);
      const drawn = buildDieline(reading.spec);
      const wanted = buildDieline(spec);
      expect(drawn.ok, key).toBe(true);
      expect(drawn.parts.map((p) => [p.id, p.blankWidthMm, p.blankHeightMm]), key).toEqual(wanted.parts.map((p) => [p.id, p.blankWidthMm, p.blankHeightMm]));
    }
  });

  it('turns "not stated" into a gap, not a size', () => {
    const [{ spec }] = readDielineAnswer({ boxes: [form({ title: 'Box', style: 'rigid_drawer', length_mm: 150, width_mm: 90 })] });
    expect(spec.height_mm).toBeNull();
    expect(spec.board).toBeNull();
    expect(spec.sizes_are).toBeNull();
    expect(buildDieline(spec).checks[0].message).toBe('What is the height of "Box", in mm?');
  });

  it('names the field when an answer is out of range, and takes no more than six boxes', () => {
    expect(() => readDielineAnswer({ boxes: [{ ...(form(DIELINE_EXAMPLES[0].spec) as object), length_mm: -5 }] })).toThrow(/length_mm/);
    expect(readDielineAnswer({ boxes: Array.from({ length: 9 }, () => form(DIELINE_EXAMPLES[0].spec)) })).toHaveLength(6);
    expect(readDielineAnswer({})).toEqual([]);
    expect(readDielineAnswer(null)).toEqual([]);
  });
});

describe('sizes are looked up in the request', () => {
  const spec: DielineSpec = { title: 'Box', style: 'rigid_lid_and_base', length_mm: 200, width_mm: 152.4, height_mm: 60 };
  it('finds mm, cm, inches and Arabic digits', () => {
    expect(sizesNotInText(spec, '20cm x 6" x 60mm')).toEqual([]);
    expect(sizesNotInText(spec, 'صندوق ٢٠٠ × ١٥٢٫٤ × ٦٠ ملم')).toEqual([]);
    expect(sizesNotInText({ ...spec, length_mm: 1200 }, '1,200 x 152,4 x 60')).toEqual([]);
  });
  it('reports a size nobody wrote', () => {
    expect(sizesNotInText(spec, 'A box 20 cm long and 6 inches wide for 500 pieces')).toEqual(['height 60 mm']);
    expect(sizesNotInText({ ...spec, height_mm: null }, 'A box 20 cm by 6 inches')).toEqual([]);
  });
  it('gives a number the unit it was written with', () => {
    expect(lengthsIn('20x15.5 x 5cm').sort((a, b) => a - b)).toEqual([50, 155, 200]);
    expect(lengthsIn('L20 x W 15 x H 5 cm')).toEqual([50, 150, 200]);
    // With no unit it could be any of them.
    expect(lengthsIn('60')).toEqual([60, 600, 1524]);
    expect(lengthsIn('a 1.2 m run, 3mm board')).toEqual([3, 1200]);
  });
});

it('tells the model what to correct', () => {
  expect(describeProblems(['The cup and jar overlap.'])).toContain('- The cup and jar overlap.');
});
