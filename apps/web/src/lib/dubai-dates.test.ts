import { describe, expect, it } from 'vitest';
import { dubaiDaysAgo, previousMonth, shiftIsoDate } from './dubai-dates';

// 01:30 on 22 December in Dubai, still 21 December in UTC.
const EARLY_MORNING = new Date('2026-12-21T21:30:00Z');

describe('dubaiDaysAgo', () => {
  it("counts from Dubai's day, not UTC's", () => {
    expect(dubaiDaysAgo(0, EARLY_MORNING)).toBe('2026-12-22');
    expect(dubaiDaysAgo(1, EARLY_MORNING)).toBe('2026-12-21');
    expect(dubaiDaysAgo(30, EARLY_MORNING)).toBe('2026-11-22');
  });
});

describe('shiftIsoDate', () => {
  it('crosses months and years', () => {
    expect(shiftIsoDate('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftIsoDate('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('previousMonth', () => {
  it('steps back a month, across a year', () => {
    expect(previousMonth('2026-12-22')).toBe('2026-11');
    expect(previousMonth('2027-01-01')).toBe('2026-12');
  });
});
