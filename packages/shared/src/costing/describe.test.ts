import { describe, expect, it } from 'vitest';
import { describeTemplateLine } from './describe';
import { resolveParameters } from './engine';
import { EFLUTE_MAILER_TEMPLATE } from './templates/starters';
import type { ProductTemplate } from './types';

describe('describeTemplateLine', () => {
  it('describes the E-flute mailer starter at its defaults without internal values', () => {
    const parameters = resolveParameters(EFLUTE_MAILER_TEMPLATE, {});
    const text = describeTemplateLine(EFLUTE_MAILER_TEMPLATE, parameters);

    expect(text).toBe(
      'Shipping mailer — E-flute, roll end tuck front (192 × 146 × 79mm, 1 colour, solid colour, peel-and-seal strip, tear strip, paperboard cradle)',
    );
    expect(text).not.toMatch(/make in-house/);
    expect(text).not.toMatch(/, 0\b/);
  });

  it('never prints a factory price or freight, even when set', () => {
    const parameters = resolveParameters(EFLUTE_MAILER_TEMPLATE, {
      source: 'buy from factory',
      supplier_unit_price: 3.4,
      freight_per_order: 900,
    });
    const text = describeTemplateLine(EFLUTE_MAILER_TEMPLATE, parameters);
    expect(text).not.toMatch(/3\.4|900|factory/);
  });

  it('keeps meaningful numbers with their label and unit, and catches money inputs of older templates', () => {
    const template = {
      name: 'Folding carton',
      parameters: [
        { key: 'board_gsm', label: 'Board', type: 'NUMBER', unit: 'gsm' },
        { key: 'windows', label: 'Windows', type: 'NUMBER' },
        { key: 'die_charge', label: 'Die charge', type: 'NUMBER', unit: 'AED' },
        { key: 'foil', label: 'Gold foil', type: 'BOOLEAN' },
      ],
    } as Pick<ProductTemplate, 'name' | 'parameters'>;
    expect(
      describeTemplateLine(template, { board_gsm: 350, windows: 0, die_charge: 250, foil: true }),
    ).toBe('Folding carton (board 350 gsm, gold foil)');
  });
});
