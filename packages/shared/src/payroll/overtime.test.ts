import { describe, expect, it } from 'vitest';
import { overtimeFromTimesheets } from './overtime';

const SUNDAY = 0;
const day = (workDate: string, hours: number) => ({ workDate, hours });

describe('overtimeFromTimesheets', () => {
  it('has none in an ordinary week', () => {
    expect(overtimeFromTimesheets([day('2026-12-07', 8), day('2026-12-08', 6)], SUNDAY)).toEqual({
      overtimeHours: 0, overtimeHoursPremium: 0,
    });
  });

  it('counts the hours past eight in a day, across that day’s entries', () => {
    expect(overtimeFromTimesheets([day('2026-12-07', 5), day('2026-12-07', 5.5)], SUNDAY)).toEqual({
      overtimeHours: 2.5, overtimeHoursPremium: 0,
    });
  });

  it('counts every hour on the weekly rest day at the premium rate', () => {
    // 13 December 2026 is a Sunday.
    expect(overtimeFromTimesheets([day('2026-12-13', 10), day('2026-12-14', 9)], SUNDAY)).toEqual({
      overtimeHours: 1, overtimeHoursPremium: 10,
    });
  });

  it('follows the shop’s own rest day, or none', () => {
    const friday = [day('2026-12-11', 6)];
    expect(overtimeFromTimesheets(friday, 5).overtimeHoursPremium).toBe(6);
    expect(overtimeFromTimesheets(friday, null).overtimeHoursPremium).toBe(0);
    expect(overtimeFromTimesheets([day('2026-12-13', 9)], null)).toEqual({ overtimeHours: 1, overtimeHoursPremium: 0 });
  });
});
