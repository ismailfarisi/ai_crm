import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FinanceModule } from '../finance/finance.module';
import { TaxModule } from '../tax/tax.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AiModule } from '../ai/ai.module';
import { FinanceAccount } from '../finance/entities/finance-account.entity';
import { JournalEntry } from '../finance/entities/journal-entry.entity';
import { PurchaseOrder } from '../purchasing/entities/purchase-order.entity';
import { PurchaseOrderLine } from '../purchasing/entities/purchase-order-line.entity';
import { PurchasePolicyEntity } from '../purchasing/entities/purchase-policy.entity';
import { Supplier } from '../purchasing/entities/supplier.entity';
import {
  BillPayment,
  SupplierBill,
  SupplierBillLine,
} from './entities/supplier-bill.entity';
import {
  PrepaidAmortization,
  PrepaidSchedule,
} from './entities/prepaid-schedule.entity';
import { AmortizationStore } from '../overheads/amortization.store';
import { PrepaidService } from '../overheads/prepaid.service';
import { PayablesController } from './payables.controller';
import { PayablesService } from './payables.service';
import { BillCaptureService } from './bill-capture.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      SupplierBill,
      SupplierBillLine,
      BillPayment,
      PrepaidSchedule,
      PrepaidAmortization,
      Supplier,
      PurchaseOrder,
      PurchaseOrderLine,
      PurchasePolicyEntity,
      FinanceAccount,
      JournalEntry,
    ]),
    FinanceModule,
    TaxModule,
    NotificationsModule,
    AiModule,
  ],
  controllers: [PayablesController],
  providers: [
    PayablesService,
    BillCaptureService,
    PrepaidService,
    AmortizationStore,
  ],
  exports: [PayablesService, BillCaptureService, PrepaidService],
})
export class PayablesModule {}
