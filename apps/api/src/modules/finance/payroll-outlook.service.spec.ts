import { PayrollOutlookService } from './payroll-outlook.service';

const T = 't1';
const day = (iso: string) => new Date(`${iso}T23:59:59.999Z`);

function build(tables: Record<string, any[]>) {
  const manager: any = {
    getRepository: (entity: { name: string }) => ({
      find: async () => tables[entity.name] ?? [],
    }),
  };
  const service = new PayrollOutlookService({ manager } as any);
  return (from: string, to: string, today = '2026-12-24') =>
    service.pending(T, day(from), day(to), today);
}

const staff = {
  Employee: [
    {
      id: 'e1',
      status: 'ACTIVE',
      joiningDate: '2026-01-01',
      leavingDate: null,
    },
  ],
  SalaryPackage: [
    {
      employeeId: 'e1',
      effectiveFrom: '2026-01-01',
      basic: 5000,
      housing: 1000,
      transport: 0,
      otherAllowances: [],
    },
  ],
};

describe('PayrollOutlookService.pending', () => {
  it('estimates the month from salary packages when it has no payroll run', async () => {
    expect(await build(staff)('2026-01-01', '2026-12-24')).toEqual([
      { month: '2026-12', amount: 6000, basis: 'ESTIMATE' },
    ]);
  });

  it('uses a draft run’s cost', async () => {
    const pending = build({
      ...staff,
      PayrollRun: [
        {
          id: 'r1',
          period: '2026-12',
          status: 'DRAFT',
          totalSalaryCost: 6500,
          totalPensionEmployer: 100,
        },
      ],
    });
    expect(await pending('2026-12-01', '2026-12-24')).toEqual([
      { month: '2026-12', amount: 6600, basis: 'DRAFT' },
    ]);
  });

  it('counts a posted run dated after the report ends, at what it did to expenses', async () => {
    const pending = build({
      ...staff,
      PayrollRun: [{ id: 'r1', period: '2026-12', status: 'APPROVED' }],
      LedgerAccount: [{ id: 'exp', type: 'EXPENSE' }],
      JournalEntry: [
        {
          entryDate: new Date('2026-12-31T00:00:00Z'),
          lines: [
            { ledgerAccountId: 'exp', debit: 7000, credit: 0 },
            { ledgerAccountId: 'exp', debit: 0, credit: 1500 },
            { ledgerAccountId: 'payable', debit: 0, credit: 5500 },
          ],
        },
      ],
    });
    expect(await pending('2026-12-01', '2026-12-24')).toEqual([
      { month: '2026-12', amount: 5500, basis: 'POSTED_LATER' },
    ]);
  });

  it('has nothing pending once the posted run is inside the report', async () => {
    const pending = build({
      ...staff,
      PayrollRun: [{ id: 'r1', period: '2026-12', status: 'APPROVED' }],
    });
    expect(await pending('2026-12-01', '2026-12-31')).toEqual([]);
  });

  it('includes earlier months after the last posted run', async () => {
    const pending = build({
      ...staff,
      PayrollRun: [{ id: 'r1', period: '2026-10', status: 'PAID' }],
    });
    expect(
      (await pending('2026-01-01', '2026-12-24')).map((p) => p.month),
    ).toEqual(['2026-11', '2026-12']);
  });

  it('never estimates a month that has not begun', async () => {
    expect(await build(staff)('2026-01-01', '2027-03-31')).toEqual([
      { month: '2026-12', amount: 6000, basis: 'ESTIMATE' },
    ]);
  });

  it('is empty for a shop with no staff', async () => {
    expect(await build({})('2026-01-01', '2026-12-24')).toEqual([]);
  });
});
