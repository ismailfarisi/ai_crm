import { daysEmployed, packageGross, periodBounds } from '@saas/shared';
import type { Employee } from '../payroll/entities/employee.entity';
import type { SalaryPackage } from '../payroll/entities/salary-package.entity';

const toIso = (d: Date | string): string =>
  typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10);

/** A package's monthly gross. */
export const grossOf = (p: SalaryPackage): number =>
  packageGross({
    basic: Number(p.basic),
    housing: Number(p.housing),
    transport: Number(p.transport),
    otherAllowances: (p.otherAllowances ?? []).map((a) => ({
      label: a.label,
      amount: Number(a.amount),
    })),
  });

/** The package in effect on `day` (`YYYY-MM-DD`). */
export function packageAt(
  packages: SalaryPackage[],
  employeeId: string,
  day: string,
): SalaryPackage | null {
  let best: SalaryPackage | null = null;
  for (const p of packages) {
    if (p.employeeId !== employeeId || toIso(p.effectiveFrom) > day) continue;
    if (!best || toIso(p.effectiveFrom) > toIso(best.effectiveFrom)) best = p;
  }
  return best;
}

/** Gross pay of everyone employed in `month` (`YYYY-MM`), at the package in effect at its end. */
export function projectedGross(
  employees: Employee[],
  packages: SalaryPackage[],
  month: string,
): number {
  const { last } = periodBounds(month);
  let total = 0;
  for (const e of employees) {
    const days = daysEmployed({
      period: month,
      joiningDate: toIso(e.joiningDate),
      leavingDate: e.leavingDate ? toIso(e.leavingDate) : null,
    });
    if (days <= 0) continue;
    const pkg = packageAt(packages, e.id, last);
    if (pkg) total += grossOf(pkg);
  }
  return total;
}
