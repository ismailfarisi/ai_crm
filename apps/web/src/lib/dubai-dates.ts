import { todayInDubai } from '@saas/shared';

const DAY = 24 * 60 * 60 * 1000;

/**
 * `YYYY-MM-DD` moved by whole days. Date-only, so it is done in UTC where a
 * day is always 24 hours: no time zone can move it to the wrong day.
 */
export function shiftIsoDate(iso: string, days: number): string {
  return new Date(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/**
 * The day `days` before today in Dubai.
 *
 * `new Date().toISOString().slice(0, 10)` is today in UTC, which is still
 * yesterday in Dubai until 4am — so defaults and limits built on it were a day
 * behind for the first four hours of every day.
 */
export function dubaiDaysAgo(days: number, now: Date = new Date()): string {
  return shiftIsoDate(todayInDubai(now), -days);
}

/** `YYYY-MM` of the month before the one `iso` falls in. */
export function previousMonth(iso: string): string {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
}
