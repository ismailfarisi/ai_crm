import { AiModule } from '@/modules/ai/ai.module';
import { AuthModule } from '@/modules/auth/auth.module';
import { AutomationsModule } from '@/modules/automations/automations.module';
import { AutomationScheduleReconcileModule } from '@/modules/automations/schedules/automation-schedule-reconcile.module';
import { CatalogModule } from '@/modules/catalog/catalog.module';
import { ChannelsModule } from '@/modules/channels/channels.module';
import { ContactsModule } from '@/modules/contacts/contacts.module';
import { CustomersModule } from '@/modules/customers/customers.module';
import { FinanceModule } from '@/modules/finance/finance.module';
import { HealthModule } from '@/modules/health/health.module';
import { ImportsModule } from '@/modules/imports/imports.module';
import { InventoryModule } from '@/modules/inventory/inventory.module';
import { InvitationsModule } from '@/modules/invitations/invitations.module';
import { MailModule } from '@/modules/mail/mail.module';
import { EmailModule } from '@/modules/email/email.module';
import { OrdersModule } from '@/modules/orders/orders.module';
import { OrganizationsModule } from '@/modules/organizations/organizations.module';
import { PayablesModule } from '@/modules/payables/payables.module';
import { ProductionModule } from '@/modules/production/production.module';
import { TaxModule } from '@/modules/tax/tax.module';
import { DielinesModule } from '@/modules/dielines/dielines.module';
import { EInvoicingModule } from '@/modules/einvoicing/e-invoicing.module';
import { CreditsModule } from '@/modules/credits/credits.module';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { ApprovalNotificationsModule } from '@/modules/approval-notifications/approval-notifications.module';
import { BillingModule } from '@/modules/billing/billing.module';
import { PaymentsModule } from '@/modules/payments/payments.module';
import { AuditModule } from '@/modules/audit/audit.module';
import { StorageModule } from '@/modules/storage/storage.module';
import { PurchasingModule } from '@/modules/purchasing/purchasing.module';
import { QuotesModule } from '@/modules/quotes/quotes.module';
import { RbacModule } from '@/modules/rbac/rbac.module';
import { TeamsModule } from '@/modules/teams/teams.module';
import { TemporalModule } from '@/modules/temporal/temporal.module';
import { UsersModule } from '@/modules/users/users.module';
import { SavedViewsModule } from '@/modules/saved-views/saved-views.module';
import { CustomObjectsModule } from '@/modules/custom-objects/custom-objects.module';
import { AssistantModule } from '@/modules/assistant/assistant.module';
import { OverheadsModule } from '@/modules/overheads/overheads.module';
import { PayrollModule } from '@/modules/payroll/payroll.module';
import { JobCostingModule } from '@/modules/job-costing/job-costing.module';
import { RfqInboxModule } from '@/modules/rfq-inbox/rfq-inbox.module';
import { PlatformModule } from '@/modules/platform/platform.module';
import { AiChasersModule } from '@/modules/ai-chasers/ai-chasers.module';

/**
 * The feature module registry, kept out of `app.module.ts` and
 * `worker.module.ts` so that adding a feature touches one file instead of two
 * import blocks and two arrays — the shape that makes concurrent feature
 * branches conflict.
 *
 * Everything the HTTP app serves. Order is preserved from the original
 * `AppModule` imports array.
 */
export const FEATURE_MODULES = [
  // The spine first: the audit interceptor and the file store are what every
  // other module assumes is already there.
  AuditModule,
  StorageModule,
  AiModule,
  RbacModule,
  UsersModule,
  AuthModule,
  OrganizationsModule,
  ContactsModule,
  CustomersModule,
  TeamsModule,
  InvitationsModule,
  MailModule,
  HealthModule,
  TemporalModule,
  QuotesModule,
  CatalogModule,
  ChannelsModule,
  // Per-user OAuth mailboxes — Gmail sync runs on @Cron, so API process only.
  EmailModule,
  AutomationsModule,
  // Rewrites automations' Temporal Schedules at boot: API process only.
  AutomationScheduleReconcileModule,
  FinanceModule,
  PurchasingModule,
  InventoryModule,
  ImportsModule,
  PayablesModule,
  OrdersModule,
  ProductionModule,
  TaxModule,
  CreditsModule,
  EInvoicingModule,
  // Die lines drawn from a description, a customer's request or a costed quote line.
  DielinesModule,
  NotificationsModule,
  // Delivers approval notices from the outbox: API process only.
  ApprovalNotificationsModule,
  BillingModule,
  PaymentsModule,
  SavedViewsModule,
  CustomObjectsModule,
  AssistantModule,
  // Recurring bills and prepaid release run on @Cron, so API process only.
  OverheadsModule,
  // Employees, salary packages, payroll runs and end-of-service gratuity.
  PayrollModule,
  // Timesheets and the actual labour cost of jobs.
  JobCostingModule,
  // New RFQ emails become costed draft quotes; runs on @Cron, so API process only.
  RfqInboxModule,
  // AI follow-ups for quotes and overdue invoices; runs on @Cron, so API process only.
  AiChasersModule,
  // The people running Kerf managing the companies that use it.
  PlatformModule,
];

/**
 * The subset the standalone Temporal worker needs.
 *
 * Deliberately NOT `FEATURE_MODULES` minus a couple of entries. The worker
 * process only needs enough of the graph to satisfy TypeORM's relation
 * closure and its own activities; it currently runs without TeamsModule,
 * MailModule, CatalogModule, AutomationsModule or FinanceModule, and widening
 * CustomObjectsModule is included because the automation agent exposes its
 * records as permission-filtered tools. If you add another module here,
 * do it because the worker needs it, not for symmetry.
 */
export const WORKER_FEATURE_MODULES = [
  // The worker records what its activities change, same as the HTTP app.
  AuditModule,
  TemporalModule,
  RbacModule,
  UsersModule,
  ContactsModule,
  CustomersModule,
  InvitationsModule,
  AiModule,
  ChannelsModule,
  QuotesModule,
  PurchasingModule,
  InventoryModule,
  CustomObjectsModule,
  // assistant turns report their steps through AssistantEventsService
  AssistantModule,
];
