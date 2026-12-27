import { describe, expect, it } from 'vitest';
import { expectedInvoiceDay, vatPayments } from './forecast';

describe('vatPayments', () => {
  const base = { anchor: '2026-01-01', frequency: 'QUARTERLY' as const, today: '2026-12-24' };

  it('pays a quarter’s net VAT on the 28th of the month after it', () => {
    expect(vatPayments({ ...base, netByMonth: { '2026-10': 100, '2026-11': 200, '2026-12': 300 } })).toEqual([
      { dueDate: '2027-01-28', amount: 600 },
    ]);
  });

  it('leaves out a period whose due day has passed', () => {
    expect(vatPayments({ ...base, netByMonth: { '2026-08': 500, '2026-12': 300 } })).toEqual([
      { dueDate: '2027-01-28', amount: 300 },
    ]);
  });

  it('still owes the last period until its due day', () => {
    expect(vatPayments({ ...base, today: '2027-01-10', netByMonth: { '2026-12': 300, '2027-01': 40 } })).toEqual([
      { dueDate: '2027-01-28', amount: 300 },
      { dueDate: '2027-04-28', amount: 40 },
    ]);
  });

  it('carries VAT the shop is owed forward instead of paying it out', () => {
    expect(vatPayments({ ...base, netByMonth: { '2026-12': -250, '2027-02': 100, '2027-05': 400 } })).toEqual([
      { dueDate: '2027-07-28', amount: 250 },
    ]);
  });

  it('follows monthly filing', () => {
    expect(vatPayments({ ...base, frequency: 'MONTHLY', netByMonth: { '2026-12': 10, '2027-01': 20 } })).toEqual([
      { dueDate: '2027-01-28', amount: 10 },
      { dueDate: '2027-02-28', amount: 20 },
    ]);
  });
});

describe('expectedInvoiceDay', () => {
  it('is the day the job is due, when that is still ahead', () => {
    expect(expectedInvoiceDay({ today: '2026-12-24', orderedOn: '2026-12-01', jobsDue: ['2027-01-05', '2027-02-10'] })).toBe('2027-02-10');
  });
  it('is thirty days after the order when no job has a date', () => {
    expect(expectedInvoiceDay({ today: '2026-12-24', orderedOn: '2026-12-10', jobsDue: [] })).toBe('2027-01-09');
  });
  it('is never in the past', () => {
    expect(expectedInvoiceDay({ today: '2026-12-24', orderedOn: '2026-10-01', jobsDue: ['2026-11-01'] })).toBe('2026-12-24');
  });
});
