import { BadRequestException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import {
  createFinanceAccountSchema,
  createRecurringExpenseSchema,
  updateFinanceAccountSchema,
} from '@saas/shared';
import { ZodValidationPipe } from '@/common/pipes/zod-validation.pipe';
import { Test, TestingModule } from '@nestjs/testing';
import { FinanceController } from './finance.controller';
import { FinanceService } from './finance.service';
import { LedgerService } from './ledger.service';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';

describe('FinanceController', () => {
  let controller: FinanceController;
  let financeService: jest.Mocked<Partial<FinanceService>>;
  let ledgerService: jest.Mocked<Partial<LedgerService>>;

  const mockUser: AuthenticatedUser = {
    id: 'user-123',
    organizationId: 'tenant-123',
    email: 'finance@example.com',
    roleId: 'role-admin',
    permissions: ['finance:read', 'finance:manage'],
  };

  beforeEach(async () => {
    financeService = {
      getOverview: jest.fn().mockResolvedValue({
        totalCash: 50000,
        currency: 'USD',
        monthlyInflow: 10000,
        monthlyOutflow: 4000,
        netCashflow: 6000,
        monthlyBurnRate: 0,
        runwayMonths: Infinity,
        accounts: [],
        recentCashflowSeries: [],
      }),
      findAllAccounts: jest.fn().mockResolvedValue([]),
      createAccount: jest.fn().mockResolvedValue({ id: 'acc-1' } as any),
      transferFunds: jest.fn().mockResolvedValue({
        fromAccount: {} as any,
        toAccount: {} as any,
        journalEntry: {} as any,
      }),
      findAllBudgets: jest.fn().mockResolvedValue([]),
      createBudget: jest.fn().mockResolvedValue({ id: 'bud-1' } as any),
      findAllSubscriptions: jest.fn().mockResolvedValue([]),
      createSubscription: jest.fn().mockResolvedValue({ id: 'sub-1' } as any),
      findAllJournalEntries: jest.fn().mockResolvedValue([]),
    };

    ledgerService = {
      list: jest.fn().mockResolvedValue([]),
      trialBalance: jest.fn().mockResolvedValue({
        rows: [],
        totalDebit: 0,
        totalCredit: 0,
        difference: 0,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [FinanceController],
      providers: [
        {
          provide: FinanceService,
          useValue: financeService,
        },
        {
          provide: LedgerService,
          useValue: ledgerService,
        },
      ],
    }).compile();

    controller = module.get<FinanceController>(FinanceController);
  });

  it('should get treasury overview', async () => {
    const result = await controller.getOverview(mockUser);
    expect(financeService.getOverview).toHaveBeenCalledWith('tenant-123');
    expect(result.totalCash).toBe(50000);
  });

  it('should list all accounts', async () => {
    const result = await controller.findAllAccounts(mockUser);
    expect(financeService.findAllAccounts).toHaveBeenCalledWith('tenant-123');
    expect(result).toEqual([]);
  });

  it('should create an account', async () => {
    const dto = { name: 'Savings Account', accountType: 'BANK' as const };
    const result = await controller.createAccount(mockUser, dto);
    expect(financeService.createAccount).toHaveBeenCalledWith(
      'tenant-123',
      dto,
    );
    expect(result).toEqual({ id: 'acc-1' });
  });

  it('should transfer funds', async () => {
    const dto = { fromAccountId: 'acc-1', toAccountId: 'acc-2', amount: 500 };
    await controller.transferFunds(mockUser, dto);
    expect(financeService.transferFunds).toHaveBeenCalledWith(
      'tenant-123',
      dto,
    );
  });

  it('should list and create budgets', async () => {
    await controller.findAllBudgets(mockUser);
    expect(financeService.findAllBudgets).toHaveBeenCalledWith('tenant-123');

    const budgetDto = {
      category: 'Sales',
      period: 'MONTHLY' as const,
      budgetAmount: 5000,
      startDate: '2026-08-01',
      endDate: '2026-08-31',
    };
    await controller.createBudget(mockUser, budgetDto);
    expect(financeService.createBudget).toHaveBeenCalledWith(
      'tenant-123',
      budgetDto,
    );
  });

  it('should list and create subscriptions', async () => {
    await controller.findAllSubscriptions(mockUser);
    expect(financeService.findAllSubscriptions).toHaveBeenCalledWith(
      'tenant-123',
    );

    const subDto = createRecurringExpenseSchema.parse({
      vendorName: 'Slack',
      category: 'Communication',
      amount: 15,
      billingInterval: 'MONTHLY',
      startDate: '2026-09-01',
    });
    await controller.createSubscription(mockUser, subDto);
    expect(financeService.createSubscription).toHaveBeenCalledWith(
      'tenant-123',
      { userId: mockUser.id, permissions: mockUser.permissions },
      subDto,
    );
  });

  describe('account validation', () => {
    const pipesOf = (method: string) => {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        FinanceController,
        method,
      );
      return Object.values(args ?? {}).flatMap((arg: any) => arg.pipes ?? []);
    };

    it('validates account create and update bodies with the shared schemas', () => {
      expect(pipesOf('createAccount').map((p: any) => p.schema)).toContain(
        createFinanceAccountSchema,
      );
      expect(pipesOf('updateAccount').map((p: any) => p.schema)).toContain(
        updateFinanceAccountSchema,
      );
    });

    it('turns an unknown account type into a 400, not a database error', () => {
      const pipe = new ZodValidationPipe(createFinanceAccountSchema);
      expect(() =>
        pipe.transform({ name: 'Main bank', accountType: 'SAVINGS' }),
      ).toThrow(BadRequestException);
      expect(() => pipe.transform({ accountType: 'BANK' })).toThrow(
        BadRequestException,
      );
      expect(
        pipe.transform({
          name: ' Main bank ',
          accountType: 'BANK',
          currency: 'aed',
          balance: '1500',
        }),
      ).toEqual({
        name: 'Main bank',
        accountType: 'BANK',
        currency: 'AED',
        balance: 1500,
      });
    });

    it('leaves an omitted account number alone on update', () => {
      const pipe = new ZodValidationPipe(updateFinanceAccountSchema);
      expect(pipe.transform({ name: 'Petty cash' })).toEqual({
        name: 'Petty cash',
      });
      expect(pipe.transform({ accountNumber: '' })).toEqual({
        accountNumber: null,
      });
    });
  });
});
