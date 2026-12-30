import { withPriceStatus } from './price-status';

const confirmed = new Date('2026-01-01T00:00:00Z');
const current = { costPerUom: 5, costConfirmedAt: confirmed };

describe('whether a material price is confirmed', () => {
  it('dates a confirmation, and keeps the date when nothing moved', () => {
    expect(
      withPriceStatus({ costPerUom: 6, costConfirmed: true }, current)
        .costConfirmedAt,
    ).not.toEqual(confirmed);
    expect(
      withPriceStatus({ costPerUom: 5, costConfirmed: true }, current)
        .costConfirmedAt,
    ).toBe(confirmed);
    expect(
      withPriceStatus({ costPerUom: 5, costConfirmed: true }).costConfirmedAt,
    ).toBeInstanceOf(Date);
  });

  it('makes a changed price an estimate again unless somebody says otherwise', () => {
    expect(withPriceStatus({ costPerUom: 6 }, current)).toEqual({
      costPerUom: 6,
      costConfirmedAt: null,
    });
    expect(withPriceStatus({ costConfirmed: false }, current)).toEqual({
      costConfirmedAt: null,
    });
    expect(withPriceStatus({ costPerUom: 5 })).toEqual({
      costPerUom: 5,
      costConfirmedAt: null,
    });
  });

  it('leaves the status alone when the price is not touched', () => {
    const rename: { name: string; costPerUom?: number } = { name: 'Board' };
    expect(withPriceStatus(rename, current)).toEqual({ name: 'Board' });
    expect(withPriceStatus({ costPerUom: 5 }, current)).toEqual({
      costPerUom: 5,
    });
  });
});
