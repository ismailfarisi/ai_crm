import { z } from 'zod';
import { addCalendarDays, documentDay, startOfDocumentDate } from './dates';

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 08:00');

/** When the business works, in its own time zone (`DOCUMENT_TIME_ZONE`). */
export const workWeekSchema = z
  .object({
    /** 0 is Sunday, as in `Date.getDay`. */
    days: z
      .array(z.number().int().min(0).max(6))
      .min(1, 'Pick at least one working day')
      .transform((days) => [...new Set(days)].sort((a, b) => a - b)),
    start: clock,
    /** The moment work stops: 19:00 means nothing at or after 19:00. */
    end: clock,
    /** Single days off, as YYYY-MM-DD. */
    holidays: z
      .array(z.iso.date('Use a date such as 2027-01-01'))
      .max(100, 'Keep at most 100 holidays')
      .transform((days) => [...new Set(days)].sort()),
  })
  .refine((week) => week.end > week.start, {
    path: ['end'],
    message: 'Closing time must be later than opening time',
  });

export type WorkWeek = z.output<typeof workWeekSchema>;

/** Until an organisation sets its own: Monday to Saturday, 08:00 to 19:00. */
export const DEFAULT_WORK_WEEK: WorkWeek = {
  days: [1, 2, 3, 4, 5, 6],
  start: '08:00',
  end: '19:00',
  holidays: [],
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** `day` is a calendar day, YYYY-MM-DD. */
export function isWorkingDay(week: WorkWeek, day: string): boolean {
  return week.days.includes(new Date(`${day}T00:00:00Z`).getUTCDay()) && !week.holidays.includes(day);
}

/** `time` (HH:mm) on the calendar day `day`, where the business is. */
export function businessTime(day: string, time: string): Date {
  const [h, m] = time.split(':').map(Number);
  return new Date(startOfDocumentDate(day).getTime() + (h * 60 + m) * 60_000);
}

/** `at` itself when it falls in working time, else the next opening time. */
export function nextWorkingTime(week: WorkWeek, at: Date): Date {
  let day = documentDay(at);
  // One working day a week and 100 holidays still opens within this many days.
  for (let i = 0; i < 800; i++, day = addCalendarDays(day, 1)) {
    if (!isWorkingDay(week, day)) continue;
    const opens = businessTime(day, week.start);
    if (at < opens) return opens;
    if (at < businessTime(day, week.end)) return at;
  }
  throw new Error('This work week never opens');
}

/** When work of this length ends, started at `from` and done in working hours only. */
export function addWorkingMinutes(week: WorkWeek, from: Date, minutes: number): Date {
  let at = nextWorkingTime(week, from);
  let left = minutes * 60_000;
  // Ten years of days: past that the answer is only "very late".
  for (let i = 0; i < 3650; i++) {
    const closes = businessTime(documentDay(at), week.end);
    const today = closes.getTime() - at.getTime();
    if (left <= today) return new Date(at.getTime() + left);
    left -= today;
    at = nextWorkingTime(week, closes);
  }
  return at;
}

/** A day after `at`, not counting days nobody works. */
export function oneWorkingDayLater(week: WorkWeek, at: Date): Date {
  let later = new Date(at.getTime() + DAY_MS);
  for (let i = 0; i < 800 && !isWorkingDay(week, documentDay(later)); i++) {
    later = new Date(later.getTime() + DAY_MS);
  }
  return later;
}
