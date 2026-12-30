import type { ExprValue } from './expression';
import type { TemplateParameter } from './types';

/**
 * Parameters that are about how the shop makes or buys the item, not what the
 * customer gets. Templates saved before `internal` existed are caught by key.
 */
const INTERNAL_KEYS = new Set([
  'source',
  'supplier_unit_price',
  'freight_per_order',
]);

/** A money-valued input ("AED", "USD") is a cost, never customer text. */
const CURRENCY_UNIT = /^[A-Z]{3}$/;
const COST_KEY = /(^|_)(price|cost|freight|duty|margin|markup)(_|$)/;

function isInternal(spec: TemplateParameter | undefined, key: string): boolean {
  if (spec?.internal) return true;
  if (INTERNAL_KEYS.has(key) || COST_KEY.test(key)) return true;
  return !!spec?.unit && CURRENCY_UNIT.test(spec.unit.trim());
}

/** Options whose value says nothing without its label: "paper lining", "magnetic closure". */
const NAMED_OPTIONS = new Set([
  'covering',
  'lining',
  'closure',
  'insert',
  'handles',
  'lamination',
  'print',
  'outside print',
  'inside print',
  'fold',
]);

/** "Gold foil" reads "gold foil" in a list; "UV varnish" and "the UAE" stay as they are. */
const inSentence = (label: string): string =>
  /^.[A-Z]/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1);

function phrase(spec: TemplateParameter | undefined, key: string, value: ExprValue): string | null {
  if (value === false || value === '' || value === 'none') return null;
  if (value === true) return inSentence(spec?.label ?? key.replace(/_/g, ' ')).replace(/^deliver /, 'delivery ');
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value === 0) return null;
    const unit = spec?.unit?.trim();
    const amount = !unit ? String(value) : unit === '%' ? `${value}%` : `${value} ${unit}`;
    return spec?.label ? `${inSentence(spec.label)} ${amount}` : amount;
  }
  const text = String(value).trim();
  const noun = spec?.label.trim().toLowerCase() ?? '';
  if (text && noun === 'printed sides') return `printed ${text === 'both sides' ? 'on both sides' : `on ${text}`}`;
  return text && NAMED_OPTIONS.has(noun) && !text.toLowerCase().includes(noun) ? `${text} ${noun}` : text || null;
}

/**
 * The size of the finished piece. Two bags of different sizes printed the same
 * words at two prices, because only a box's length, width and height were read.
 */
function sizeOf(specs: Map<string, TemplateParameter>, p: Record<string, ExprValue | undefined>): string | null {
  const mm = (key: string): number | null => {
    const value = p[key];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 && !specs.get(key)?.internal ? value : null;
  };
  const size = (...keys: string[]): string | null => {
    const values = keys.map(mm);
    return values.every((value) => value !== null) ? `${values.join(' × ')}mm` : null;
  };
  const folded = size('folded_w_mm', 'folded_h_mm');
  const diameter = mm('diameter_mm');
  return (
    size('length_mm', 'width_mm', 'height_mm') ??
    (diameter ? [`${diameter}mm diameter`, size('height_mm')].filter(Boolean).join(' × ') : null) ??
    size('width_mm', 'gusset_mm', 'height_mm') ??
    size('width_mm', 'height_mm', 'depth_mm') ??
    size('width_mm', 'height_mm') ??
    size('label_w_mm', 'label_h_mm') ??
    (folded ? `${folded}${p.fold && p.fold !== 'none' ? ' folded' : ''}` : null) ??
    size('blank_w_mm', 'blank_h_mm') ??
    // A template with sizes of its own: say each by its label.
    ([...specs.values()]
      .filter((spec) => spec.type === 'NUMBER' && spec.unit?.trim() === 'mm' && mm(spec.key) !== null)
      .map((spec) => `${inSentence(spec.label)} ${mm(spec.key)}mm`)
      .join(', ') || null)
  );
}

/** The template's name as a customer should read it. */
function clientName(name: string, p: Record<string, ExprValue | undefined>): string {
  // "Fabric bag — dust bag, pouch or tote" helps somebody pick the template.
  const plain = name.replace(/ — [^—]* or [^—]*$/, '').replace(/ \(trading\)$/, '');
  return p.collar === false ? plain.replace(/\bcollared /, '') : plain;
}

/**
 * The customer-facing description of a template line: "Rigid gift box (200 ×
 * 150 × 80mm, matt lamination)". Dimensions first, then each option the
 * customer chose. Switched-off options, zero or blank values and shop-side
 * inputs (sourcing, factory price, freight) are left out.
 */
export function describeTemplateLine(
  template: { name: string; parameters?: TemplateParameter[] | null },
  parameters: Record<string, ExprValue | undefined>,
): string {
  const specs = new Map((template.parameters ?? []).map((spec) => [spec.key, spec]));
  const extras: string[] = [];
  for (const [key, value] of Object.entries(parameters)) {
    if (value === undefined || value === null) continue;
    if (key.endsWith('_mm')) continue;
    const spec = specs.get(key);
    if (isInternal(spec, key)) continue;
    const text = phrase(spec, key, value);
    if (text) extras.push(text);
  }

  const name = clientName(template.name, parameters);
  const detail = [sizeOf(specs, parameters), ...extras].filter(Boolean).join(', ');
  return detail ? `${name} (${detail})` : name;
}

/** The words written before sizes and options were named, still on older quotes. */
function describedBefore(
  template: { name: string; parameters?: TemplateParameter[] | null },
  p: Record<string, ExprValue | undefined>,
): string {
  const specs = new Map((template.parameters ?? []).map((spec) => [spec.key, spec]));
  const extras = Object.entries(p).flatMap(([key, value]) => {
    const spec = specs.get(key);
    if (value === undefined || value === null || key.endsWith('_mm') || isInternal(spec, key)) return [];
    if (value === false || value === '' || value === 'none' || value === 0) return [];
    const label = (spec?.label ?? key.replace(/_/g, ' ')).toLowerCase();
    if (value === true) return [label];
    if (typeof value !== 'number') return [String(value).trim()];
    const unit = spec?.unit?.trim();
    const amount = !unit ? String(value) : unit === '%' ? `${value}%` : `${value} ${unit}`;
    return [spec?.label ? `${label} ${amount}` : amount];
  });
  const box = [p.length_mm, p.width_mm, p.height_mm];
  const detail = [box.every((v) => typeof v === 'number') ? `${box.join(' × ')}mm` : '', ...extras].filter(Boolean).join(', ');
  return detail ? `${template.name} (${detail})` : template.name;
}

/** Whether a line still carries the words this file wrote, not a person's own. */
export function isWrittenDescription(
  template: { name: string; parameters?: TemplateParameter[] | null },
  parameters: Record<string, ExprValue | undefined>,
  description: string,
): boolean {
  return description === describeTemplateLine(template, parameters) || description === describedBefore(template, parameters);
}
