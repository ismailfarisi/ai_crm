import 'reflect-metadata';
import { createServer } from 'node:http';
import { Worker, NativeConnection } from '@temporalio/worker';
import { NestFactory } from '@nestjs/core';
import * as expenseActivities from './modules/finance/workflows/activities/expense.activities';
import * as quoteActivities from './modules/quotes/workflows/quote.activities';
import * as automationActivities from './modules/automations/workflows/automation.activities';
import { createChannelAiActivities } from './modules/channels/workflows/activities/channel-ai.activities';
import { ChannelThreadService } from './modules/channels/services/channel-thread.service';
import { ChannelAgentService } from './modules/channels/services/channel-agent.service';
import { CustomerSenderService } from './modules/channels/services/customer-sender.service';
import { CustomerLookupService } from './modules/channels/services/customer-lookup.service';
import { CatalogLookupService } from './modules/channels/services/catalog-lookup.service';
import { IntentAgentConfigService } from './modules/channels/services/intent-agent-config.service';
import { WorkerModule } from './worker.module';
import { AiService } from './modules/ai/ai.service';
import { ChannelsService } from './modules/channels/channels.service';
import { ChannelIdempotencyService } from './modules/channels/services/channel-idempotency.service';
import { QuotesService } from './modules/quotes/quotes.service';
import { AiAgentService } from './modules/channels/services/ai-agent.service';
import { TenantContextService } from './common/context/tenant-context.service';
import { SkillRegistry } from './modules/channels/skills/skill.registry';
import { RbacService } from './modules/rbac/rbac.service';
import { createAgentReactActivities } from './modules/channels/workflows/activities/agent-react.activities.impl';
import { AuditService } from './modules/audit/audit.service';
import { CustomObjectToolFactoryService } from './modules/custom-objects/services/custom-object-tool-factory.service';
import { CustomObjectsService } from './modules/custom-objects/services/custom-objects.service';
import { AssistantEventsService } from './modules/assistant/assistant-events.service';
import { createAssistantActivities } from './modules/assistant/assistant.activities';
import { createAutomationActions } from './modules/automations/workflows/automation-actions';
import { createShopActions } from './modules/automations/workflows/shop-actions';
import { NotificationsService } from './modules/notifications/notifications.service';
import { DataSource } from 'typeorm';
import { MailService } from './modules/mail/mail.service';
import { ContactsService } from './modules/contacts/contacts.service';
import { UsersService } from './modules/users/users.service';
import { CustomRecordsService } from './modules/custom-objects/services/custom-records.service';
import { createScheduledTickActivities } from './modules/automations/workflows/scheduled-tick.activities';
import { AutomationsService } from './modules/automations/automations.service';
import { AutomationWorkflow } from './modules/automations/entities/automation-workflow.entity';
import { buildAutomationsQueueActivities } from './modules/automations/workflows/automations-queue.activities';
import { createRunRecordActivities } from './modules/automations/workflows/run-record.activities';
import { AutomationExecution } from './modules/automations/entities/automation-execution.entity';
import { TemporalService } from './modules/temporal/temporal.service';
import { BillingService } from './modules/billing/billing.service';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ApprovalNotifierService } from './modules/approval-notifications/approval-notifier.service';

/**
 * Standalone Temporal worker process — separate from the NestJS API server.
 * Registers one Worker per task queue used by `client.workflow.start()` calls
 * across the app (finance, quotes, automations, channel AI). Most activities
 * are plain DI-free functions; the channel-ai-queue is the first to need
 * real, DI-resolved services (AiService, ChannelsService, QuotesService,
 * AiAgentService), so this process also bootstraps a slim NestJS application
 * context (WorkerModule) just for that — never the real AppModule, which
 * would double-fire its cron jobs in both processes.
 */
async function run(): Promise<void> {
  const address = process.env.TEMPORAL_ADDRESS || 'localhost:7233';
  const connection = await NativeConnection.connect({ address });
  const appContext = await NestFactory.createApplicationContext(WorkerModule, {
    logger: ['error', 'warn'],
  });

  try {
    const channelAiActivities = createChannelAiActivities({
      aiService: appContext.get(AiService),
      channelsService: appContext.get(ChannelsService),
      quotesService: appContext.get(QuotesService),
      aiAgentService: appContext.get(AiAgentService),
      tenantContext: appContext.get(TenantContextService),
      idempotency: appContext.get(ChannelIdempotencyService),
      threads: appContext.get(ChannelThreadService),
      intentAgentConfigService: appContext.get(IntentAgentConfigService),
      channelAgents: appContext.get(ChannelAgentService),
      customerSenders: appContext.get(CustomerSenderService),
      customerLookup: appContext.get(CustomerLookupService),
      catalogLookup: appContext.get(CatalogLookupService),
    });
    const agentReactActivities = createAgentReactActivities({
      aiService: appContext.get(AiService),
      rbacService: appContext.get(RbacService),
      skillRegistry: appContext.get(SkillRegistry),
      auditService: appContext.get(AuditService),
      customObjectToolFactory: appContext.get(CustomObjectToolFactoryService),
      customObjectsService: appContext.get(CustomObjectsService),
      customRecordsService: appContext.get(CustomRecordsService),
      tenantContext: appContext.get(TenantContextService),
      idempotency: appContext.get(ChannelIdempotencyService),
      channelAgents: appContext.get(ChannelAgentService),
    });
    const automationActions = createAutomationActions({
      mail: appContext.get(MailService),
      ai: appContext.get(AiService),
      contacts: appContext.get(ContactsService),
      quotes: appContext.get(QuotesService),
      users: appContext.get(UsersService),
      rbac: appContext.get(RbacService),
      audit: appContext.get(AuditService),
      tenantContext: appContext.get(TenantContextService),
      idempotency: appContext.get(ChannelIdempotencyService),
    });
    // Chat messages, the bell and read-only lookups for automation steps.
    const shopActions = createShopActions({
      dataSource: appContext.get(DataSource),
      channels: appContext.get(ChannelsService),
      notifications: appContext.get(NotificationsService),
      users: appContext.get(UsersService),
      rbac: appContext.get(RbacService),
      audit: appContext.get(AuditService),
      tenantContext: appContext.get(TenantContextService),
      idempotency: appContext.get(ChannelIdempotencyService),
    });
    // Schedule ticks start real runs through AutomationsService (reachable
    // here through QuotesModule -> AutomationsModule).
    const scheduledTickActivities = createScheduledTickActivities({
      workflows: appContext.get(getRepositoryToken(AutomationWorkflow)),
      executions: appContext.get(getRepositoryToken(AutomationExecution)),
      automations: appContext.get(AutomationsService),
      billing: appContext.get(BillingService),
      tenantContext: appContext.get(TenantContextService),
      // Asks whether the previous scheduled run is still going.
      temporal: appContext.get(TemporalService),
    });
    // Every step and approval of a run is written to the run record.
    const runRecordActivities = createRunRecordActivities({
      executions: appContext.get(getRepositoryToken(AutomationExecution)),
      tenantContext: appContext.get(TenantContextService),
      approvalNotifier: appContext.get(ApprovalNotifierService, {
        strict: false,
      }),
    });
    const assistantActivities = createAssistantActivities({
      events: appContext.get(AssistantEventsService),
      tenantContext: appContext.get(TenantContextService),
    });

    const workers = await Promise.all([
      Worker.create({
        connection,
        taskQueue: 'finance-queue',
        workflowsPath:
          require.resolve('./modules/finance/workflows/expense-approval.workflow'),
        activities: expenseActivities,
      }),
      Worker.create({
        connection,
        taskQueue: 'quotes-queue',
        workflowsPath:
          require.resolve('./modules/quotes/workflows/quote.workflow'),
        activities: quoteActivities,
      }),
      Worker.create({
        connection,
        taskQueue: 'automations-queue',
        // Workflow code only (dynamicDagWorkflow, scheduledTickWorkflow): it
        // is bundled into Temporal's sandbox.
        workflowsPath: require.resolve(
          './modules/automations/workflows/automations-queue.workflows',
        ),
        activities: buildAutomationsQueueActivities({
          automationActivities,
          automationActions: { ...automationActions, ...shopActions },
          agentReactActivities,
          scheduledTickActivities,
          runRecordActivities,
        }),
      }),
      Worker.create({
        connection,
        taskQueue: 'channel-ai-queue',
        workflowsPath:
          require.resolve('./modules/channels/workflows/channel-ai.workflow'),
        activities: channelAiActivities,
      }),
      Worker.create({
        connection,
        taskQueue: 'assistant-queue',
        workflowsPath: require.resolve('./modules/channels/workflows/agent-react.workflow'),
        activities: { ...agentReactActivities, ...assistantActivities },
      }),
    ]);

    console.log(
      'Temporal worker(s) started: finance-queue, quotes-queue, automations-queue, channel-ai-queue, assistant-queue',
    );

    // Container-local only. A running process alone does not prove that the
    // workflow and activity pollers have started on every queue.
    const readiness = createServer((_request, response) => {
      const ready = workers.every((worker) => {
        const status = worker.getStatus();
        return (
          status.runState === 'RUNNING' &&
          status.workflowPollerState === 'POLLING' &&
          status.activityPollerState === 'POLLING'
        );
      });
      response.writeHead(ready ? 200 : 503).end();
    });
    readiness.listen(9465, '127.0.0.1');
    try {
      await Promise.all(workers.map((w) => w.run()));
    } finally {
      readiness.close();
    }
  } finally {
    await appContext.close();
    await connection.close();
  }
}

run().catch((err) => {
  console.error('Temporal worker failed to start:', err);
  process.exit(1);
});
