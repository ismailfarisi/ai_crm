import { round2 } from './calc';

/** Hours in an ordinary working day; anything past it is overtime. */
export const STANDARD_DAY_HOURS = 8;
/** Sunday. The rest day a six-day week uses unless the shop sets its own. */
export const DEFAULT_WEEKLY_REST_DAY = 0;

/**
 * Overtime from a month's timesheet entries for one employee: hours past
 * eight in a day at the ordinary overtime rate, and every hour worked on the
 * weekly rest day at the premium rate. `restDay` is 0 (Sunday) to 6, or null
 * when the shop has none.
 *
 * Timesheets carry hours, not times of day, so night work (also premium)
 * cannot be told apart and is typed on the payroll line.
 */
export function overtimeFromTimesheets(
  entries: readonly { workDate: string; hours: number }[],
  restDay: number | null,
): { overtimeHours: number; overtimeHoursPremium: number } {
  const byDay = new Map<string, number>();
  for (const e of entries) byDay.set(e.workDate, (byDay.get(e.workDate) ?? 0) + Number(e.hours));
  let normal = 0;
  let premium = 0;
  for (const [day, hours] of byDay) {
    if (new Date(`${day}T00:00:00Z`).getUTCDay() === restDay) premium += hours;
    else normal += Math.max(0, hours - STANDARD_DAY_HOURS);
  }
  return { overtimeHours: round2(normal), overtimeHoursPremium: round2(premium) };
}
