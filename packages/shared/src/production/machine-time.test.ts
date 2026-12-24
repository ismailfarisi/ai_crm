import { describe, expect, it } from 'vitest';
import { machineMinutes } from './machine-time';

const entry = (employeeId: string, workDate: string, hours: number) => ({ employeeId, workDate, hours });

describe('machineMinutes', () => {
  it('counts a crew working together once', () => {
    const crew = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => entry(id, '2026-12-07', 8));
    expect(machineMinutes(48 * 60, crew)).toBe(8 * 60);
  });

  it('runs as long as the person who was on it longest that day', () => {
    expect(machineMinutes(11 * 60, [entry('a', '2026-12-07', 8), entry('b', '2026-12-07', 3)])).toBe(8 * 60);
  });

  it('adds up different days, and one person’s several entries', () => {
    expect(
      machineMinutes(13 * 60, [
        entry('a', '2026-12-07', 3), entry('a', '2026-12-07', 2),
        entry('a', '2026-12-08', 8),
      ]),
    ).toBe(13 * 60);
  });

  it('keeps clocked minutes no timesheet accounts for', () => {
    expect(machineMinutes(90, [])).toBe(90);
    expect(machineMinutes(16 * 60 + 30, [entry('a', '2026-12-07', 8), entry('b', '2026-12-07', 8)])).toBe(8 * 60 + 30);
  });

  it('never exceeds the minutes on the operation', () => {
    expect(machineMinutes(60, [entry('a', '2026-12-07', 8)])).toBe(60);
  });
});
