'use client';

import { useState } from 'react';
import { X } from 'lucide-react';
import { formatDisplayDate, PERMISSIONS, workWeekSchema, type WorkWeek } from '@saas/shared';
import { useUpdateOrganization } from '@/hooks/use-organization';
import { useCan } from '@/lib/session-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/field';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/primitives';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** Shown Monday first; the numbers are `Date.getDay`. */
const ORDER = [1, 2, 3, 4, 5, 6, 0];

/** When the AI may message staff about jobs. Saves on its own, like the logo. */
export function WorkWeekCard({ workWeek }: { workWeek: WorkWeek }) {
  const save = useUpdateOrganization();
  const canEdit = useCan({ permission: PERMISSIONS.ORG_UPDATE });
  const [week, setWeek] = useState(workWeek);
  const [holiday, setHoliday] = useState('');

  const parsed = workWeekSchema.safeParse(week);
  const dirty = JSON.stringify(week) !== JSON.stringify(workWeek);
  const toggle = (day: number) =>
    setWeek({
      ...week,
      days: week.days.includes(day) ? week.days.filter((d) => d !== day) : [...week.days, day].sort((a, b) => a - b),
    });
  const addHoliday = () => {
    if (holiday && !week.holidays.includes(holiday)) {
      setWeek({ ...week, holidays: [...week.holidays, holiday].sort() });
    }
    setHoliday('');
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-semibold text-ink">Working days and hours</CardTitle>
      </CardHeader>
      <CardBody>
        <fieldset disabled={!canEdit} className="space-y-4">
          <legend className="mb-3 text-xs text-ink-subtle">
            The AI only asks staff about jobs in these hours, UAE time. People on leave in Payroll are not asked.
          </legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {ORDER.map((day) => (
              <label key={day} className="flex items-center gap-2 text-sm text-ink">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={week.days.includes(day)}
                  onChange={() => toggle(day)}
                />
                {DAYS[day]}
              </label>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Opens"
              type="time"
              value={week.start}
              onChange={(e) => setWeek({ ...week, start: e.target.value })}
            />
            <Input
              label="Closes"
              type="time"
              value={week.end}
              onChange={(e) => setWeek({ ...week, end: e.target.value })}
            />
          </div>
          <div className="space-y-2">
            <div className="flex items-end gap-2">
              <Input label="Holiday" type="date" value={holiday} onChange={(e) => setHoliday(e.target.value)} />
              <Button type="button" variant="outline" disabled={!holiday} onClick={addHoliday}>
                Add
              </Button>
            </div>
            {week.holidays.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {week.holidays.map((day) => (
                  <li
                    key={day}
                    className="flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs text-ink"
                  >
                    {formatDisplayDate(day)}
                    <button
                      type="button"
                      aria-label={`Remove ${formatDisplayDate(day)}`}
                      onClick={() => setWeek({ ...week, holidays: week.holidays.filter((d) => d !== day) })}
                    >
                      <X className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {!parsed.success && (
            <p className="text-xs text-danger" role="alert">
              {parsed.error.issues[0]?.message}
            </p>
          )}
          {canEdit && (
            <Button
              type="button"
              loading={save.isPending}
              disabled={!dirty || !parsed.success}
              onClick={() => parsed.success && save.mutate({ workWeek: parsed.data })}
            >
              Save working hours
            </Button>
          )}
        </fieldset>
      </CardBody>
    </Card>
  );
}
