import { DIELINE_READING_JSON_SCHEMA, type DielineSpec } from '@saas/shared';

interface Node {
  type?: string;
  properties?: Record<string, Node>;
  items?: Node;
  enum?: string[];
}

/** For tests: a description written out the way a model answers, every field filled in. */
export function answerForm(spec: DielineSpec, notCovered: string[] = []) {
  const box = (DIELINE_READING_JSON_SCHEMA as Node).properties?.boxes.items;
  return fill(box as Node, { ...spec, not_covered: notCovered });
}

function fill(schema: Node, value: unknown): unknown {
  if (schema.type === 'object') {
    const from = (value ?? {}) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(schema.properties ?? {}).map(([key, child]) => [
        key,
        fill(child, from[key]),
      ]),
    );
  }
  if (schema.type === 'array') {
    return ((value ?? []) as unknown[]).map((v) =>
      fill(schema.items as Node, v),
    );
  }
  if (value !== null && value !== undefined) return value;
  if (schema.enum) {
    return (
      ['not_stated', 'none', 'plain'].find((v) => schema.enum?.includes(v)) ??
      schema.enum[0]
    );
  }
  if (schema.type === 'boolean') return false;
  return schema.type === 'string' ? '' : 0;
}
