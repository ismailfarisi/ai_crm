import { DEFAULT_WORK_WEEK, type WorkOrderDto } from '@saas/shared';
import { forecastJob, paceOf } from './job-forecast';

// Monday 4 January 2027, 08:00 in Dubai. A working day is 11 hours.
const now = new Date('2027-01-04T04:00:00Z');
const job = (over: Partial<WorkOrderDto> = {}, op: object = {}) =>
  ({
    templateName: 'Rigid box',
    dueDate: '2027-01-04T00:00:00.000Z',
    operations: [
      { status: 'DONE', estimatedSetupMinutes: 0, estimatedRunMinutes: 9000 },
      {
        status: 'PENDING',
        workCenterId: 'cutter',
        estimatedSetupMinutes: 60,
        estimatedRunMinutes: 540,
        actualMinutes: 0,
        runningSince: null,
        ...op,
      },
    ],
    ...over,
  }) as WorkOrderDto;
const pace = (templateName: string | null, ratio: number, jobs = 5) => ({
  workCenterId: 'cutter',
  templateName,
  ratio,
  jobs,
});
const run = (
  j: WorkOrderDto,
  paces = [] as never[] | ReturnType<typeof pace>[],
  said: string | null = null,
) => forecastJob(j, paces, DEFAULT_WORK_WEEK, now, said);

describe('job forecast', () => {
  it('fits ten hours into today by the estimate, but not at the usual pace', () => {
    expect(run(job())).toEqual({
      finish: '2027-01-04',
      saidByStaff: false,
      late: false,
    });
    expect(run(job(), [pace(null, 1.4)])).toMatchObject({
      finish: '2027-01-05',
      late: true,
    });
  });

  it('prefers the same template, and ignores too little history', () => {
    const op = { workCenterId: 'cutter' };
    const paces = [pace(null, 1.4), pace('Rigid box', 1.1), pace('Sign', 2, 2)];
    expect(paceOf(paces, { templateName: 'Rigid box' }, op)?.ratio).toBe(1.1);
    expect(paceOf(paces, { templateName: 'Sign' }, op)?.ratio).toBe(1.4);
    expect(
      paceOf(paces, { templateName: null }, { workCenterId: 'x' }),
    ).toBeNull();
  });

  it('counts time already spent, including a running clock', () => {
    const spent = {
      status: 'RUNNING',
      actualMinutes: 300,
      runningSince: '2027-01-04T02:00:00Z',
    };
    // 14 hours at the usual pace, 7 already worked.
    expect(run(job({}, spent), [pace(null, 1.4)])).toMatchObject({
      late: false,
    });
  });

  it('takes the day staff gave over its own sum, unless it has passed', () => {
    expect(run(job(), [], '2027-01-06')).toEqual({
      finish: '2027-01-06',
      saidByStaff: true,
      late: true,
    });
    expect(run(job(), [], '2027-01-02')).toMatchObject({ saidByStaff: false });
  });

  it('says nothing without estimates, and does not call an overdue job a forecast', () => {
    expect(run(job({ operations: [] }))).toBeNull();
    expect(run(job({ dueDate: '2027-01-02T00:00:00.000Z' }))).toMatchObject({
      late: false,
    });
    expect(run(job({ dueDate: null }))).toMatchObject({ late: false });
  });
});
