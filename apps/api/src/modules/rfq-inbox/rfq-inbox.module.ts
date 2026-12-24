import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from '../ai/ai.module';
import { ApprovalNotificationsModule } from '../approval-notifications/approval-notifications.module';
import { CatalogModule } from '../catalog/catalog.module';
import { Customer } from '../customers/entities/customer.entity';
import { EmailAccount } from '../email/entities/email-account.entity';
import { EmailAttachment } from '../email/entities/email-attachment.entity';
import { EmailMessage } from '../email/entities/email-message.entity';
import { EmailThread } from '../email/entities/email-thread.entity';
import { EmailModule } from '../email/email.module';
import { OrdersModule } from '../orders/orders.module';
import { QuotesModule } from '../quotes/quotes.module';
import { RfqIntake } from './entities/rfq-intake.entity';
import { RfqInboxService } from './rfq-inbox.service';

/**
 * Reads new RFQ emails into costed draft quotes, and customers' purchase
 * orders into a check against their quote. Runs on @Cron, so it is
 * registered in the API process only.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      RfqIntake,
      EmailAccount,
      EmailAttachment,
      EmailMessage,
      EmailThread,
      Customer,
    ]),
    AiModule,
    ApprovalNotificationsModule,
    CatalogModule,
    EmailModule,
    OrdersModule,
    QuotesModule,
  ],
  providers: [RfqInboxService],
  exports: [RfqInboxService],
})
export class RfqInboxModule {}
