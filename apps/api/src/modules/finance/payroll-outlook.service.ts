import { Injectable } from '@nestjs/common';
import { DataSource, LessThanOrEqual, MoreThan, And, Not } from 'typeorm';
import {
  addMonthsClamped,
  periodBounds,
  todayInDubai,
  type PendingPayrollDto,
} from '@saas/shared';
import { Employee } from '../payroll/entities/employee.entity';
import { PayrollRun } from '../payroll/entities/payroll-run.entity';
import { SalaryPackage } from '../payroll/entities/salary-package.entity';
import { JournalEntry } from './entities/journal-entry.entity';
import { LedgerAccount } from './entities/ledger-account.entity';
import { projectedGross } from './payroll-projection';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Payroll a profit and loss report does not hold yet. Payroll posts on the
 * last day of its month, once approved, so until then the month's biggest
 * running cost is missing from a report that ends today.
 *
 * Reads payroll entities directly: PayrollModule already imports finance.
 */
@Injectable()
export class PayrollOutlookService {
  constructor(private readonly dataSource: DataSource) {}

  async pending(
    tenantId: string,
    from: Date,
    to: Date,
    today: string = todayInDubai(),
  ): Promise<PendingPayrollDto[]> {
    const manager = this.dataSource.manager;
    const first = from.toISOString().slice(0, 7);
    const lastDay = to.toISOString().slice(0, 10);
    // A month that has not begun has no cost yet.
    const lastMonth = [lastDay.slice(0, 7), today.slice(0, 7)].sort()[0];
    if (lastMonth < first) return [];

    const [runs, employees, packages] = await Promise.all([
      manager
        .getRepository(PayrollRun)
        .find({ where: { tenantId, status: Not('VOIDED') } }),
      manager
        .getRepository(Employee)
        .find({ where: { tenantId, status: 'ACTIVE' } }),
      manager.getRepository(SalaryPackage).find({ where: { tenantId } }),
    ]);

    const out: PendingPayrollDto[] = [];
    const posted = runs.filter((r) => r.status !== 'DRAFT');
    const monthEnd = periodBounds(lastMonth).last;
    if (posted.some((r) => r.period === lastMonth) && lastDay < monthEnd) {
      const amount = await this.expensedAfter(
        tenantId,
        to,
        new Date(`${monthEnd}T23:59:59.999Z`),
      );
      if (amount) {
        out.push({ month: lastMonth, amount, basis: 'POSTED_LATER' });
      }
    }

    // Payroll posts in month order, so what is missing is what follows the
    // last posted run. A shop that never ran payroll here may keep earlier
    // months elsewhere: only the report's last month is assumed missing.
    const lastPosted = posted
      .map((r) => r.period)
      .sort()
      .at(-1);
    let month = lastPosted ? nextMonth(lastPosted) : lastMonth;
    if (month < first) month = first;
    for (; month <= lastMonth; month = nextMonth(month)) {
      const draft = runs.find(
        (r) => r.period === month && r.status === 'DRAFT',
      );
      const amount = round2(
        draft
          ? Number(draft.totalSalaryCost) +
              Number(draft.totalPensionEmployer ?? 0)
          : projectedGross(employees, packages, month),
      );
      if (amount > 0) {
        out.push({ month, amount, basis: draft ? 'DRAFT' : 'ESTIMATE' });
      }
    }
    return out;
  }

  /** What payroll entries dated in (after, until] did to the expense accounts. */
  private async expensedAfter(
    tenantId: string,
    after: Date,
    until: Date,
  ): Promise<number> {
    const manager = this.dataSource.manager;
    const [entries, accounts] = await Promise.all([
      manager.getRepository(JournalEntry).find({
        where: {
          tenantId,
          referenceType: 'PAYROLL',
          entryDate: And(MoreThan(after), LessThanOrEqual(until)),
        },
      }),
      manager
        .getRepository(LedgerAccount)
        .find({ where: { tenantId, type: 'EXPENSE' }, withDeleted: true }),
    ]);
    const expense = new Set(accounts.map((a) => a.id));
    let total = 0;
    for (const line of entries.flatMap((e) => e.lines ?? [])) {
      if (line.ledgerAccountId && expense.has(line.ledgerAccountId)) {
        total += Number(line.debit ?? 0) - Number(line.credit ?? 0);
      }
    }
    return round2(total);
  }
}

function nextMonth(month: string): string {
  return addMonthsClamped(`${month}-01`, 1).slice(0, 7);
}
