import {
  addWorkingMinutes,
  documentDay,
  elapsedMinutes,
  type WorkOrderDto,
  type WorkOrderOperationDto,
  type WorkWeek,
} from '@saas/shared';
import type { OperationPace } from '../../production/production.service';

/** Fewer finished jobs than this are chance, not a habit. */
export const MIN_PACE_JOBS = 3;

export interface JobForecast {
  /** YYYY-MM-DD, where the business is. */
  finish: string;
  /** Staff named the day themselves. */
  saidByStaff: boolean;
  /** Still in time today, but expected to finish after its due day. */
  late: boolean;
}

/** How a step usually compares with its estimate; the closest history wins. */
export function paceOf(
  paces: OperationPace[],
  job: Pick<WorkOrderDto, 'templateName'>,
  op: Pick<WorkOrderOperationDto, 'workCenterId'>,
): OperationPace | null {
  const enough = paces.filter(
    (p) => p.workCenterId === op.workCenterId && p.jobs >= MIN_PACE_JOBS,
  );
  return (
    enough.find((p) => p.templateName && p.templateName === job.templateName) ??
    enough.find((p) => p.templateName === null) ??
    null
  );
}

/** Working minutes left on the job, at the pace its work centres really run. */
function minutesLeft(
  job: WorkOrderDto,
  paces: OperationPace[],
  now: Date,
): number {
  let left = 0;
  for (const op of job.operations) {
    if (op.status === 'DONE' || op.status === 'SKIPPED') continue;
    // One freak month should not make every forecast absurd.
    const pace = Math.min(3, Math.max(0.5, paceOf(paces, job, op)?.ratio ?? 1));
    const expected = (op.estimatedSetupMinutes + op.estimatedRunMinutes) * pace;
    const spent =
      op.actualMinutes +
      (op.runningSince ? elapsedMinutes(op.runningSince, now) : 0);
    // Past its expected time and still open: nearly done is the best guess.
    left += Math.max(expected - spent, expected * 0.1);
  }
  return left;
}

/**
 * When the job should finish if someone works on it from now on: a day staff
 * gave, else the work left spread over opening hours, one step at a time. It
 * knows nothing about other jobs queueing for the same machine, so a job it
 * calls late is late at best. Null when there is nothing to go on.
 */
export function forecastJob(
  job: WorkOrderDto,
  paces: OperationPace[],
  week: WorkWeek,
  now: Date,
  staffSaid: string | null,
): JobForecast | null {
  const today = documentDay(now);
  const saidByStaff = !!staffSaid && staffSaid >= today;
  let finish: string;
  if (saidByStaff) finish = staffSaid;
  else {
    const left = minutesLeft(job, paces, now);
    if (!left) return null;
    finish = documentDay(addWorkingMinutes(week, now, left));
  }
  const due = job.dueDate ? documentDay(job.dueDate) : null;
  return {
    finish,
    saidByStaff,
    late: !!due && due >= today && finish > due,
  };
}
