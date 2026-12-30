import { describe, expect, it } from 'vitest';
import { quantityWithUnit } from './units';

describe('quantityWithUnit', () => {
  it('says what the quantity counts, one or many', () => {
    expect(quantityWithUnit(6, 'Roll')).toBe('6 Rolls');
    expect(quantityWithUnit(1, 'Units')).toBe('1 Unit');
    expect(quantityWithUnit(2.5, 'kg')).toBe('2.5 kg');
    expect(quantityWithUnit(12, 'Box')).toBe('12 Boxes');
  });

  it('leaves a unit of the shop’s own as typed, and none as nothing', () => {
    expect(quantityWithUnit(3, 'crates')).toBe('3 crates');
    expect(quantityWithUnit(3, null)).toBe('3');
    expect(quantityWithUnit(3, 'toString')).toBe('3 toString');
  });
});
