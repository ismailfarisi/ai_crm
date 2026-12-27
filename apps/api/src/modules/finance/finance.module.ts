import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FinanceAccount } from './entities/finance-account.entity';
import { ExpenseClaim } from './entities/expense-claim.entity';
import { CategoryBudget } from './entities/category-budget.entity';
import { RecurringExpense } from './entities/recurring-expense.entity';
import { RecurringExpenseOccurrence } from './entities/recurring-expense-occurrence.entity';
import { JournalEntry } from './entities/journal-entry.entity';
import { LedgerAccount } from './entities/ledger-account.entity';
import { FxRate } from './entities/fx-rate.entity';
import { CurrencyService } from './currency.service';
import { ReportsService } from './reports.service';
import { ReportsController } from './reports.controller';
import { Organization } from '../organizations/entities/organization.entity';
import { Invoice } from '../quotes/entities/invoice.entity';
import { Quote } from '../quotes/entities/quote.entity';
import { SupplierBill } from '../payables/entities/supplier-bill.entity';
import { CreditNote } from '../credits/entities/credit-note.entity';
import {
  SalesOrder,
  SalesOrderLine,
} from '../orders/entities/sales-order.entity';
import { WorkOrder } from '../production/entities/work-order.entity';
import { Supplier } from '../purchasing/entities/supplier.entity';
import { Employee } from '../payroll/entities/employee.entity';
import { SalaryPackage } from '../payroll/entities/salary-package.entity';
import {
  PayrollRun,
  PayrollRunLine,
} from '../payroll/entities/payroll-run.entity';
import { PensionRemittance } from '../payroll/entities/pension-remittance.entity';
import { Settlement } from '../payroll/entities/settlement.entity';
import { FinanceService } from './finance.service';
import { ForecastCommitmentsService } from './forecast-commitments.service';
import { PayrollOutlookService } from './payroll-outlook.service';
import { LedgerService } from './ledger.service';
import { ExpensesService } from './expenses.service';
import { FinanceController } from './finance.controller';
import { BooksController } from './books.controller';
import { BooksService } from './books.service';
import { ReconciliationService } from './reconciliation.service';
import { BankStatementLine } from './entities/bank-statement-line.entity';
import { BankMatch, BankMatchEntry } from './entities/bank-match.entity';
import { ExpensesController } from './expenses.controller';
import { TemporalModule } from '../temporal/temporal.module';
import { AiModule } from '../ai/ai.module';
import { TaxModule } from '../tax/tax.module';
import { StorageModule } from '../storage/storage.module';
import { Attachment } from '../storage/entities/attachment.entity';
import { ExpenseReceiptsService } from './expense-receipts.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      FinanceAccount,
      ExpenseClaim,
      CategoryBudget,
      RecurringExpense,
      RecurringExpenseOccurrence,
      JournalEntry,
      LedgerAccount,
      BankStatementLine,
      BankMatch,
      BankMatchEntry,
      // Read by the currency and reporting services; owned elsewhere.
      FxRate,
      Organization,
      Invoice,
      Quote,
      SupplierBill,
      CreditNote,
      SalesOrder,
      SalesOrderLine,
      WorkOrder,
      Supplier,
      // Read by the cash forecast; owned by payroll.
      Employee,
      SalaryPackage,
      PayrollRun,
      PayrollRunLine,
      PensionRemittance,
      Settlement,
      // Receipts are attachments on the claim.
      Attachment,
    ]),
    TemporalModule,
    AiModule,
    TaxModule,
    StorageModule,
  ],
  controllers: [
    FinanceController,
    ExpensesController,
    ReportsController,
    BooksController,
  ],
  providers: [
    FinanceService,
    ForecastCommitmentsService,
    PayrollOutlookService,
    ExpensesService,
    ExpenseReceiptsService,
    LedgerService,
    CurrencyService,
    ReportsService,
    BooksService,
    ReconciliationService,
  ],
  exports: [
    FinanceService,
    ExpensesService,
    ExpenseReceiptsService,
    LedgerService,
    CurrencyService,
  ],
})
export class FinanceModule {}
