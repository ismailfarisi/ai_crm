import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Employee } from './entities/employee.entity';
import { SalaryPackage } from './entities/salary-package.entity';
import { PensionScheme } from './entities/pension-scheme.entity';
import { Settlement } from './entities/settlement.entity';
import { User } from '../users/entities/user.entity';
import { EmployeesService } from './employees.service';
import { PayrollCryptoService } from './payroll-crypto.service';

const T = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const U1 = '44444444-4444-4444-8444-444444444444';
const IBAN = 'AE070331234567890123456';
const SCH_ON = '55555555-5555-4555-8555-555555555555';
const SCH_OFF = '66666666-6666-4666-8666-666666666666';

function repo(rows: any[]) {
  let n = 0;
  const match = (r: any, where: any) =>
    Object.entries(where ?? {}).every(([k, v]) => r[k] === v);
  return {
    rows,
    create: (d: any) => ({ ...d }),
    find: jest.fn(async ({ where }: any = {}) => rows.filter((r) => match(r, where))),
    findOne: jest.fn(async ({ where }: any = {}) => rows.find((r) => match(r, where)) ?? null),
    save: jest.fn(async (e: any) => {
      if (!e.id) {
        e.id = `id-${++n}`;
        e.createdAt = new Date();
        rows.push(e);
      }
      e.updatedAt = new Date();
      return e;
    }),
  };
}

function setup() {
  const employees = repo([]);
  const packages = repo([]);
  const users = repo([{ id: U1, tenantId: T }]);
  const schemes = repo([
    { id: SCH_ON, tenantId: T, name: 'GPSSA', isActive: true },
    { id: SCH_OFF, tenantId: T, name: 'ADPF', isActive: false },
  ]);
  const settlements = repo([]);
  const repos = new Map<any, any>([
    [Employee, employees],
    [SalaryPackage, packages],
    [User, users],
    [PensionScheme, schemes],
    [Settlement, settlements],
  ]);
  const manager: any = {
    getRepository: (e: any) => repos.get(e),
    query: jest.fn(async () => [{ current_value: employees.rows.length + 1 }]),
  };
  const dataSource: any = { manager, transaction: (cb: any) => cb(manager) };
  const crypto = new PayrollCryptoService({} as any);
  const service = new EmployeesService(dataSource, crypto);
  return { service, employees, packages, settlements, manager, crypto };
}

const input: any = {
  firstName: 'Ada', lastName: 'Okafor', jobTitle: 'Designer', department: null, userId: null,
  joiningDate: '2026-01-15', leavingDate: null, status: 'ACTIVE', nationality: null, isNational: false,
  paymentMethod: 'BANK', bankName: 'ENBD', iban: IBAN, email: null, phone: null,
};

describe('EmployeesService', () => {
  it('create numbers the employee and encrypts the IBAN', async () => {
    const { service, employees } = setup();
    const view = await service.create(T, ACTOR, input, { withIban: true });
    expect(view.employeeNumber).toMatch(/^EMP-\d{4}-0001$/);
    expect(view.fullName).toBe('Ada Okafor');
    const row = employees.rows[0];
    expect(row.ibanEncrypted).toBeTruthy();
    expect(row.ibanEncrypted).not.toContain(IBAN);
    expect(row.ibanLast4).toBe('3456');
    expect(JSON.stringify(row)).not.toContain(IBAN);
    expect(view.iban).toBe(IBAN);
  });

  it('create refuses a userId already linked in the tenant', async () => {
    const { service } = setup();
    await service.create(T, ACTOR, { ...input, userId: U1 });
    await expect(service.create(T, ACTOR, { ...input, userId: U1 })).rejects.toBeInstanceOf(ConflictException);
  });

  it('create refuses a userId from another tenant or nonexistent', async () => {
    const { service } = setup();
    await expect(service.create(OTHER, ACTOR, { ...input, userId: U1 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(T, ACTOR, { ...input, userId: '55555555-5555-4555-8555-555555555555' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('switching to CASH clears bank details', async () => {
    const { service, employees } = setup();
    const v = await service.create(T, ACTOR, input);
    await service.update(T, v.id, { paymentMethod: 'CASH' });
    const row = employees.rows[0];
    expect(row.ibanEncrypted).toBeNull();
    expect(row.ibanLast4).toBeNull();
    expect(row.bankName).toBeNull();
  });

  it('switching to BANK needs an IBAN', async () => {
    const { service } = setup();
    const v = await service.create(T, ACTOR, { ...input, paymentMethod: 'CASH', iban: null, bankName: null });
    await expect(service.update(T, v.id, { paymentMethod: 'BANK' })).rejects.toThrow('Bank payees need an IBAN');
    const ok = await service.update(T, v.id, { paymentMethod: 'BANK', iban: IBAN }, { withIban: true });
    expect(ok.iban).toBe(IBAN);
  });

  it('LEFT needs a leaving date', async () => {
    const { service } = setup();
    const v = await service.create(T, ACTOR, input);
    await expect(service.update(T, v.id, { status: 'LEFT' })).rejects.toBeInstanceOf(BadRequestException);
    const ok = await service.update(T, v.id, { status: 'LEFT', leavingDate: '2026-06-30' });
    expect(ok.status).toBe('LEFT');
  });

  it('addPackage refuses duplicates and dates before joining', async () => {
    const { service } = setup();
    const v = await service.create(T, ACTOR, input);
    const pkg = { effectiveFrom: '2026-01-15', basic: 6000, housing: 1000, transport: 500, otherAllowances: [] };
    const dto = await service.addPackage(T, v.id, ACTOR, pkg);
    expect(dto.gross).toBe(7500);
    await expect(service.addPackage(T, v.id, ACTOR, pkg)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.addPackage(T, v.id, ACTOR, { ...pkg, effectiveFrom: '2026-01-01' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('packageAt picks the latest effectiveFrom on or before the date', async () => {
    const { service, manager } = setup();
    const v = await service.create(T, ACTOR, input);
    const base = { otherAllowances: [], housing: 0, transport: 0 };
    await service.addPackage(T, v.id, ACTOR, { ...base, effectiveFrom: '2026-01-15', basic: 5000 });
    await service.addPackage(T, v.id, ACTOR, { ...base, effectiveFrom: '2026-07-01', basic: 6000 });
    expect((await service.packageAt(manager, T, v.id, '2026-06-30'))!.basic).toBe(5000);
    expect((await service.packageAt(manager, T, v.id, '2026-07-01'))!.basic).toBe(6000);
    expect(await service.packageAt(manager, T, v.id, '2026-01-14')).toBeNull();
  });

  it('shows the package in force on the UAE day, not the UTC one', async () => {
    const { service } = setup();
    const v = await service.create(T, ACTOR, input);
    const base = { otherAllowances: [], housing: 0, transport: 0 };
    await service.addPackage(T, v.id, ACTOR, { ...base, effectiveFrom: '2026-01-15', basic: 5000 });
    await service.addPackage(T, v.id, ACTOR, { ...base, effectiveFrom: '2026-07-01', basic: 6000 });
    // 01:00 on 1 July in Dubai is still 30 June in UTC.
    jest.useFakeTimers({ now: new Date('2026-06-30T21:00:00Z') });
    try {
      expect((await service.get(T, v.id)).currentPackage!.basic).toBe(6000);
      expect((await service.list(T, {})).find((e) => e.id === v.id)!.currentPackage!.basic).toBe(6000);
    } finally {
      jest.useRealTimers();
    }
  });

  it('list searches name, number and job title, scoped to the tenant', async () => {
    const { service, employees } = setup();
    await service.create(T, ACTOR, input);
    await service.create(T, ACTOR, { ...input, firstName: 'Bola', lastName: 'Ade', jobTitle: 'Welder', iban: null, paymentMethod: 'CASH' });
    employees.rows.push({ ...employees.rows[0], id: 'x', tenantId: OTHER, firstName: 'Ada' });
    expect((await service.list(T, { search: 'ADA' })).map((e) => e.firstName)).toEqual(['Ada']);
    expect((await service.list(T, { search: 'welder' })).length).toBe(1);
    expect((await service.list(T, { search: 'emp-' })).length).toBe(2);
    expect((await service.list(T, {})).length).toBe(2);
  });

  it('never decrypts an IBAN for a caller without employee:manage', async () => {
    const { service, crypto } = setup();
    const v = await service.create(T, ACTOR, input);
    const spy = jest.spyOn(crypto, 'decrypt');
    expect(v.iban).toBeNull();
    expect((await service.get(T, v.id)).iban).toBeNull();
    expect((await service.list(T, {}))[0].iban).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    expect((await service.get(T, v.id, { withIban: true })).iban).toBe(IBAN);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('lists the directory when one IBAN will not decrypt, logging the id but not the ciphertext', async () => {
    const { service, employees } = setup();
    await service.create(T, ACTOR, input);
    await service.create(T, ACTOR, { ...input, firstName: 'Bola' });
    employees.rows[1].ibanEncrypted = 'v1:corrupt';
    const log = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => undefined);
    const rows = await service.list(T, {}, { withIban: true });
    expect(rows.map((r) => r.iban)).toEqual([IBAN, null]);
    expect(rows[1].ibanLast4).toBe('3456');
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain(employees.rows[1].id);
    expect(String(log.mock.calls[0][0])).not.toContain('corrupt');
  });

  describe('compliance fields', () => {
    const national = { ...input, isNational: true, nationality: 'AE' };

    it('round-trips the new fields through create and toView', async () => {
      const { service } = setup();
      const v = await service.create(T, ACTOR, {
        ...national,
        wpsPersonId: '10000000000001',
        bankRoutingCode: '803320101',
        pensionSchemeId: SCH_ON,
        annualLeaveDaysOverride: 35,
        probationEndDate: '2026-07-15',
      });
      expect(v).toMatchObject({
        wpsPersonId: '10000000000001',
        bankRoutingCode: '803320101',
        pensionSchemeId: SCH_ON,
        annualLeaveDaysOverride: 35,
        probationEndDate: '2026-07-15',
      });
    });

    it('refuses an inactive scheme', async () => {
      const { service } = setup();
      await expect(service.create(T, ACTOR, { ...national, pensionSchemeId: SCH_OFF })).rejects.toThrow('Activate ADPF before assigning it');
    });

    it('404s a scheme that is not in the tenant', async () => {
      const { service } = setup();
      await expect(service.create(OTHER, ACTOR, { ...national, pensionSchemeId: SCH_ON })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses a scheme for a non-national', async () => {
      const { service } = setup();
      await expect(service.create(T, ACTOR, { ...input, pensionSchemeId: SCH_ON })).rejects.toThrow('Pension schemes apply to UAE and GCC nationals');
    });

    it('clears the scheme when isNational becomes false', async () => {
      const { service } = setup();
      const v = await service.create(T, ACTOR, { ...national, pensionSchemeId: SCH_ON });
      const after = await service.update(T, v.id, { isNational: false });
      expect(after.pensionSchemeId).toBeNull();
    });

    it('keeps an assigned scheme through an unrelated edit after it is deactivated', async () => {
      const { service, employees } = setup();
      const v = await service.create(T, ACTOR, { ...national, pensionSchemeId: SCH_ON });
      employees.rows[0].pensionSchemeId = SCH_OFF;
      const after = await service.update(T, v.id, { jobTitle: 'Lead' });
      expect(after.pensionSchemeId).toBe(SCH_OFF);
    });

    it('refuses a probation end before joining, on create and update', async () => {
      const { service } = setup();
      await expect(service.create(T, ACTOR, { ...input, probationEndDate: '2026-01-01' })).rejects.toBeInstanceOf(BadRequestException);
      const v = await service.create(T, ACTOR, input);
      await expect(service.update(T, v.id, { probationEndDate: '2026-01-01' })).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('a settled employee', () => {
    const ADVISORY = 'SELECT pg_advisory_xact_lock(hashtext($1))';
    const settle = (ctx: ReturnType<typeof setup>, employeeId: string, status: string) =>
      ctx.settlements.rows.push({
        id: 's1', tenantId: T, employeeId, settlementNumber: 'FS-0001', status,
      });

    it('refuses (409) a change to status, leaving date or joining date while APPROVED or PAID', async () => {
      const ctx = setup();
      const v = await ctx.service.create(T, ACTOR, { ...input, status: 'LEFT', leavingDate: '2026-09-30' });
      settle(ctx, v.id, 'APPROVED');
      for (const patch of [
        { status: 'ACTIVE', leavingDate: null },
        { leavingDate: '2026-10-15' },
        { joiningDate: '2026-02-01' },
      ] as any[]) {
        const err = await ctx.service.update(T, v.id, patch).catch((e) => e);
        expect(err).toBeInstanceOf(ConflictException);
        expect(err.message).toBe('Ada Okafor is settled by FS-0001; void the settlement first');
      }
      ctx.settlements.rows[0].status = 'PAID';
      await expect(ctx.service.update(T, v.id, { status: 'ACTIVE', leavingDate: null })).rejects.toBeInstanceOf(ConflictException);
      expect(ctx.employees.rows[0]).toMatchObject({ status: 'LEFT', leavingDate: '2026-09-30', joiningDate: '2026-01-15' });
    });

    it('allows other edits, and the same dates re-sent, and any change once the settlement is voided or still a draft', async () => {
      const ctx = setup();
      const v = await ctx.service.create(T, ACTOR, { ...input, status: 'LEFT', leavingDate: '2026-09-30' });
      settle(ctx, v.id, 'PAID');
      const ok = await ctx.service.update(T, v.id, {
        jobTitle: 'Lead', status: 'LEFT', leavingDate: '2026-09-30', joiningDate: '2026-01-15',
      });
      expect(ok.jobTitle).toBe('Lead');

      for (const status of ['DRAFT', 'VOIDED']) {
        ctx.settlements.rows[0].status = status;
        const moved = await ctx.service.update(T, v.id, { leavingDate: '2026-10-15' });
        expect(moved.leavingDate).toBe('2026-10-15');
        await ctx.service.update(T, v.id, { leavingDate: '2026-09-30' });
      }
    });

    it('takes the gratuity-opening lock before reading the employee when dates are sent, and not otherwise', async () => {
      const ctx = setup();
      const v = await ctx.service.create(T, ACTOR, input);
      ctx.manager.query.mockClear();
      await ctx.service.update(T, v.id, { jobTitle: 'Lead' });
      expect(ctx.manager.query).not.toHaveBeenCalledWith(ADVISORY, expect.anything());

      const order: string[] = [];
      ctx.manager.query.mockImplementation(async (sql: string) => {
        order.push(sql);
        return [];
      });
      const findOne = ctx.employees.findOne.getMockImplementation()!;
      ctx.employees.findOne.mockImplementation(async (a: any) => {
        order.push('load');
        return findOne(a);
      });
      await ctx.service.update(T, v.id, { status: 'LEFT', leavingDate: '2026-09-30' });
      expect(order.slice(0, 2)).toEqual([ADVISORY, 'load']);
      expect(ctx.manager.query).toHaveBeenCalledWith(ADVISORY, [`gratuity-opening:${T}`]);
    });
  });
});
