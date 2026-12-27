import {
  SalesAlertsController,
  SalesAlertsService,
} from './sales-alerts.service';
import { QuoteCorrectionsController } from './quote-corrections.controller';
import { QuoteHistoryController } from './quote-history.controller';
import { AiModule } from '../ai/ai.module';
import { QuoteOrderRecoveryService } from './quote-order-recovery.service';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Quote } from './entities/quote.entity';
import { EInvoice } from '../einvoicing/entities/e-invoice.entity';
import { QuoteProof } from './entities/quote-proof.entity';
import { Invoice } from './entities/invoice.entity';
import { InvoicePayment } from './entities/invoice-payment.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { QuotesService } from './quotes.service';
import { InvoicesService } from './invoices.service';
import { InvoicePdfService } from './invoice-pdf.service';
import { InvoiceOverdueService } from './invoice-overdue.service';
import { QuotesController } from './quotes.controller';
import { QuoteCostCheckService } from './quote-cost-check.service';
import { PublicQuotesController } from './public-quotes.controller';
import { QuoteAcceptanceService } from './quote-acceptance.service';
import { QuoteProofsController } from './quote-proofs.controller';
import { QuoteProofsService } from './quote-proofs.service';
import { QuoteResponsesService } from './quote-responses.service';
import { Attachment } from '../storage/entities/attachment.entity';
import { StorageModule } from '../storage/storage.module';
import { User } from '../users/entities/user.entity';
import { WorkOrder } from '../production/entities/work-order.entity';
import {
  BillingScheduleLine,
  SalesOrder,
  SalesOrderLine,
} from '../orders/entities/sales-order.entity';
import { FinanceModule } from '../finance/finance.module';
import { MailModule } from '../mail/mail.module';
import { AutomationsModule } from '../automations/automations.module';
import { CatalogModule } from '../catalog/catalog.module';
import { RbacModule } from '../rbac/rbac.module';
import { TaxModule } from '../tax/tax.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ApprovalNotifierModule } from '../approval-notifications/approval-notifier.module';
import { DocumentTemplatesModule } from '../document-templates/document-templates.module';
import { PaymentSettings } from '../payments/entities/payments.entity';
import { ChannelCryptoService } from '../channels/services/channel-crypto.service';

@Module({
  imports: [
    AiModule,
    TypeOrmModule.forFeature([
      Quote,
      QuoteProof,
      Attachment,
      User,
      WorkOrder,
      Invoice,
      InvoicePayment,
      Organization,
      SalesOrder,
      SalesOrderLine,
      BillingScheduleLine,
      PaymentSettings,
      EInvoice,
    ]),
    FinanceModule,
    MailModule,
    AutomationsModule,
    // Quote lines are re-priced from the catalog on save, and the margin
    // override is checked against the actor's own effective permissions.
    CatalogModule,
    RbacModule,
    TaxModule,
    NotificationsModule,
    ApprovalNotifierModule,
    DocumentTemplatesModule,
    StorageModule,
  ],
  controllers: [
    SalesAlertsController,
    QuoteCorrectionsController,
    QuoteHistoryController,
    QuotesController,
    PublicQuotesController,
    QuoteProofsController,
  ],
  providers: [
    SalesAlertsService,
    QuoteOrderRecoveryService,
    QuotesService,
    InvoicesService,
    InvoicePdfService,
    InvoiceOverdueService,
    ChannelCryptoService,
    QuoteAcceptanceService,
    QuoteProofsService,
    QuoteResponsesService,
    QuoteCostCheckService,
  ],
  exports: [
    SalesAlertsService,
    QuotesService,
    InvoicesService,
    QuoteAcceptanceService,
    QuoteProofsService,
  ],
})
export class QuotesModule {}
