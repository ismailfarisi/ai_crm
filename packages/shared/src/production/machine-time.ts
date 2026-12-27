/**
 * How long a machine ran, as opposed to how many hours people worked on it.
 *
 * An operation's `actualMinutes` adds up everyone's time: six people on one
 * press for eight hours is 48 worked hours, which is right for labour. The
 * press itself ran eight. So within a day the machine is taken to have run as
 * long as the person who was on it longest, and days add up. Clocked minutes
 * no timesheet accounts for are machine time as they stand.
 */
export function machineMinutes(
  actualMinutes: number,
  entries: readonly { employeeId: string; workDate: string; hours: number }[],
): number {
  const byDay = new Map<string, Map<string, number>>();
  let worked = 0;
  for (const e of entries) {
    const minutes = Number(e.hours) * 60;
    worked += minutes;
    const people = byDay.get(e.workDate) ?? new Map<string, number>();
    people.set(e.employeeId, (people.get(e.employeeId) ?? 0) + minutes);
    byDay.set(e.workDate, people);
  }
  let ran = Math.max(0, actualMinutes - worked);
  for (const people of byDay.values()) ran += Math.max(...people.values());
  return Math.round(Math.min(Math.max(0, actualMinutes), ran) * 100) / 100;
}
