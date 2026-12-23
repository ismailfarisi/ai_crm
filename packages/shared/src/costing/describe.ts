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

function phrase(spec: TemplateParameter | undefined, key: string, value: ExprValue): string | null {
  if (value === false || value === '' || value === 'none') return null;
  if (value === true) return (spec?.label ?? key.replace(/_/g, ' ')).toLowerCase();
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value === 0) return null;
    const unit = spec?.unit?.trim();
    const amount = !unit ? String(value) : unit === '%' ? `${value}%` : `${value} ${unit}`;
    return spec?.label ? `${spec.label.toLowerCase()} ${amount}` : amount;
  }
  const text = String(value).trim();
  return text || null;
}

/**
 * The customer-facing description of a template line: "Rigid gift box (200 ×
 * 150 × 80mm, matt)". Dimensions first, then each option the customer chose.
 * Switched-off options, zero or blank values and shop-side inputs (sourcing,
 * factory price, freight) are left out.
 */
export function describeTemplateLine(
  template: { name: string; parameters?: TemplateParameter[] | null },
  parameters: Record<string, ExprValue | undefined>,
): string {
  const p = parameters;
  const dimensions =
    typeof p.length_mm === 'number' && typeof p.width_mm === 'number' && typeof p.height_mm === 'number'
      ? `${p.length_mm} × ${p.width_mm} × ${p.height_mm}mm`
      : null;

  const specs = new Map((template.parameters ?? []).map((spec) => [spec.key, spec]));
  const extras: string[] = [];
  for (const [key, value] of Object.entries(p)) {
    if (value === undefined || value === null) continue;
    if (key.endsWith('_mm')) continue;
    const spec = specs.get(key);
    if (isInternal(spec, key)) continue;
    const text = phrase(spec, key, value);
    if (text) extras.push(text);
  }

  const detail = [dimensions, ...extras].filter(Boolean).join(', ');
  return detail ? `${template.name} (${detail})` : template.name;
}
