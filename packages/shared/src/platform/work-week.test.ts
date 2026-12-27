import { describe, expect, it } from 'vitest';
import { addWorkingMinutes, DEFAULT_WORK_WEEK, isWorkingDay, nextWorkingTime, oneWorkingDayLater, workWeekSchema } from './work-week';

// 2027-01-02 is a Saturday. The business is in Dubai, four hours ahead of UTC.
const at = (iso: string) => new Date(iso);

describe('work week', () => {
  it('keeps a time inside working hours, and moves the rest to the next opening', () => {
    const next = (iso: string) => nextWorkingTime(DEFAULT_WORK_WEEK, at(iso)).toISOString();
    expect(next('2027-01-02T10:00:00.000Z')).toBe('2027-01-02T10:00:00.000Z');
    expect(next('2027-01-02T03:59:00.000Z')).toBe('2027-01-02T04:00:00.000Z');
    // 19:00 in Dubai on Saturday: Sunday is off, so Monday 08:00.
    expect(next('2027-01-02T15:00:00.000Z')).toBe('2027-01-04T04:00:00.000Z');
    // Already Sunday in Dubai, still Saturday in UTC.
    expect(next('2027-01-02T21:00:00.000Z')).toBe('2027-01-04T04:00:00.000Z');
  });

  it('skips holidays', () => {
    const week = { ...DEFAULT_WORK_WEEK, holidays: ['2027-01-04'] };
    expect(isWorkingDay(week, '2027-01-04')).toBe(false);
    expect(nextWorkingTime(week, at('2027-01-03T10:00:00Z')).toISOString()).toBe('2027-01-05T04:00:00.000Z');
  });

  it('does not count days off when waiting a day', () => {
    expect(oneWorkingDayLater(DEFAULT_WORK_WEEK, at('2027-01-02T10:00:00Z')).toISOString()).toBe('2027-01-04T10:00:00.000Z');
    expect(oneWorkingDayLater(DEFAULT_WORK_WEEK, at('2027-01-01T10:00:00Z')).toISOString()).toBe('2027-01-02T10:00:00.000Z');
  });

  it('spreads work over opening hours only', () => {
    const ends = (iso: string, minutes: number) =>
      addWorkingMinutes(DEFAULT_WORK_WEEK, at(iso), minutes).toISOString();
    expect(ends('2027-01-02T10:00:00Z', 60)).toBe('2027-01-02T11:00:00.000Z');
    // Saturday 18:00 in Dubai: an hour today, Sunday off, an hour on Monday.
    expect(ends('2027-01-02T14:00:00Z', 120)).toBe('2027-01-04T05:00:00.000Z');
  });

  it('refuses a week that never opens', () => {
    expect(workWeekSchema.safeParse({ ...DEFAULT_WORK_WEEK, days: [] }).success).toBe(false);
    expect(workWeekSchema.safeParse({ ...DEFAULT_WORK_WEEK, end: '08:00' }).success).toBe(false);
    expect(workWeekSchema.safeParse({ ...DEFAULT_WORK_WEEK, holidays: ['2027-02-30'] }).success).toBe(false);
    expect(workWeekSchema.parse({ ...DEFAULT_WORK_WEEK, days: [3, 1, 3] }).days).toEqual([1, 3]);
  });
});
