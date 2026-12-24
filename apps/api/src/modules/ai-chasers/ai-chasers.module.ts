import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiModule } from '../ai/ai.module';
import { ApprovalNotificationsModule } from '../approval-notifications/approval-notifications.module';
import { CHASER_SENDER } from '../channels/skills/chaser-send.skill';
import { EmailMessage } from '../email/entities/email-message.entity';
import { MailModule } from '../mail/mail.module';
import { Organization } from '../organizations/entities/organization.entity';
import { Invoice } from '../quotes/entities/invoice.entity';
import { Quote } from '../quotes/entities/quote.entity';
import { AiChaser } from './entities/ai-chaser.entity';
import { AiChasersService } from './ai-chasers.service';

/**
 * AI follow-ups for open quotes and overdue invoices, sent on a person's YES.
 * Runs on @Cron, so it is registered in the API process only.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      AiChaser,
      Quote,
      Invoice,
      EmailMessage,
      Organization,
    ]),
    AiModule,
    ApprovalNotificationsModule,
    MailModule,
  ],
  providers: [
    AiChasersService,
    // Found by the chaser.send skill when a YES arrives.
    { provide: CHASER_SENDER, useExisting: AiChasersService },
  ],
  exports: [AiChasersService, CHASER_SENDER],
})
export class AiChasersModule {}
