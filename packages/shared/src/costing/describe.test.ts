import { describe, expect, it } from 'vitest';
import { describeTemplateLine, isWrittenDescription } from './describe';
import { resolveParameters } from './engine';
import { EFLUTE_MAILER_TEMPLATE, STARTER_TEMPLATES } from './templates/starters';
import type { ProductTemplate } from './types';

describe('describeTemplateLine', () => {
  it('describes the E-flute mailer starter at its defaults without internal values', () => {
    const parameters = resolveParameters(EFLUTE_MAILER_TEMPLATE, {});
    const text = describeTemplateLine(EFLUTE_MAILER_TEMPLATE, parameters);

    expect(text).toBe(
      'Shipping mailer — E-flute, roll end tuck front (192 × 146 × 79mm, 1 colour outside print, solid colour inside print, peel-and-seal strip, tear strip, paperboard cradle)',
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

  const starter = (key: string) => STARTER_TEMPLATES.find((row) => row.key === key)!.template;
  const described = (key: string, parameters = {}) =>
    describeTemplateLine(starter(key), resolveParameters(starter(key), parameters));

  it('prints the size of everything the shop makes, not only boxes', () => {
    const small = described('paper-bag', { width_mm: 180, gusset_mm: 80, height_mm: 240 });
    const large = described('paper-bag', { width_mm: 320, gusset_mm: 120, height_mm: 400 });
    expect(small).toContain('180 × 80 × 240mm');
    expect(large).toContain('320 × 120 × 400mm');
    for (const key of ['fabric-bag', 'label-run', 'folded-card', 'rigid-cylinder', 'handmade-rigid-box']) {
      expect(described(key)).toMatch(/\d+mm/);
    }
    expect(described('rigid-cylinder')).toMatch(/\d+mm diameter × \d+mm/);
  });

  it('does not call a tube with no collar collared', () => {
    expect(described('rigid-cylinder', { collar: true })).toMatch(/collar/i);
    expect(described('rigid-cylinder', { collar: false })).not.toMatch(/collar/i);
  });

  it('writes delivery, foil and folds as a customer reads them', () => {
    expect(described('handmade-rigid-box', { delivery: true })).toContain('delivery in the UAE');
    expect(described('folded-card')).toContain('side fold');
    expect(described('folded-card')).toContain('printed on both sides');
  });

  it('never prints that an item is only traded', () => {
    expect(described('bought-in-item')).not.toMatch(/trading/);
  });

  it('still knows the words it wrote before', () => {
    const template = starter('paper-bag');
    const p = resolveParameters(template, {});
    expect(isWrittenDescription(template, p, describeTemplateLine(template, p))).toBe(true);
    expect(isWrittenDescription(template, p, 'Bag for the spring launch')).toBe(false);
  });
});
