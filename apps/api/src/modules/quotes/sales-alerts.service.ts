import { Controller, Get, Header, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import {
  DOCUMENT_TIME_ZONE,
  PERMISSIONS,
  invoiceOverdueCutoff,
  type Permission,
  type SalesAlert,
  type SalesAlertKind,
} from '@saas/shared';
import { CurrentUser, RequireAnyPermission } from '@/common/decorators';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { TenantContextService } from '@/common/context/tenant-context.service';
import { NotificationsService } from '../notifications/notifications.service';

const rules = {
  FOLLOW_UP: [PERMISSIONS.QUOTE_READ, 'Review outstanding quote follow-ups'],
  EXPIRING: [PERMISSIONS.QUOTE_READ, 'Review quotes expiring within 72 hours'],
  PAYMENT_DUE: [PERMISSIONS.INVOICE_READ, 'Review overdue balances'],
  REORDER: [PERMISSIONS.SALES_ORDER_READ, 'Review possible repeat orders'],
} as const;
const kinds = Object.keys(rules) as SalesAlertKind[];
const day = 86_400_000;

@Injectable()
export class SalesAlertsService {
  private readonly logger = new Logger(SalesAlertsService.name);
  constructor(
    private readonly db: DataSource,
    private readonly context: TenantContextService,
    private readonly bell: NotificationsService,
  ) {}

  async list(
    tenant: string,
    permissions: readonly Permission[],
    now = new Date(),
  ): Promise<SalesAlert[]> {
    const jobs: Promise<SalesAlert[]>[] = [];
    if (permissions.includes(PERMISSIONS.QUOTE_READ)) {
      // Prioritize expiry over follow-up so a quote cannot appear twice.
      jobs.push(
        this.db.query(
          `
 WITH actionable AS (
 SELECT id,coalesce(quote_number,title) AS reference, customer_name AS customer,
 CASE WHEN acceptance_expires_at <= $3 THEN 'EXPIRING' ELSE 'FOLLOW_UP' END AS kind,
 CASE WHEN acceptance_expires_at <= $3 THEN acceptance_expires_at ELSE last_sent_at END AS date
 FROM quotes WHERE tenant_id=$1 AND status='APPROVED' AND accepted_at IS NULL
 AND superseded_at IS NULL AND customer_response IS NULL AND acceptance_token_hash IS NOT NULL
 AND acceptance_expires_at > $2 AND (acceptance_expires_at <= $3 OR last_sent_at <= $4)
 ), ranked AS (SELECT *,row_number() OVER (PARTITION BY kind ORDER BY date,id) AS pos FROM actionable)
 SELECT id,reference,customer,kind,date FROM ranked WHERE pos<=5 ORDER BY kind,date,id
 `,
          [tenant, now, new Date(+now + 3 * day), new Date(+now - 3 * day)],
        ),
      );
    }
    if (permissions.includes(PERMISSIONS.INVOICE_READ)) {
      // Same balance calculation as invoicePosition, performed in numeric cents
      // before limiting so settled invoices cannot displace actionable ones.
      jobs.push(
        this.db.query(
          `
 SELECT id,invoice_number AS reference,customer_name AS customer,due_date AS date,
 'PAYMENT_DUE' AS kind,currency,
 (amount-coalesce(paid_amount,0)-credited_amount+refunded_amount)::float8 AS balance
 FROM invoices WHERE tenant_id=$1 AND status IN ('ISSUED','PARTIALLY_PAID')
 AND due_date < $2 AND amount-coalesce(paid_amount,0)-credited_amount+refunded_amount>0
 ORDER BY due_date,id LIMIT 5`,
          [tenant, invoiceOverdueCutoff(now)],
        ),
      );
    }
    if (permissions.includes(PERMISSIONS.SALES_ORDER_READ)) {
      // Forecast the next order only for a stable cadence on the same catalog
      // product. A newer open order suppresses an already fulfilled pattern.
      jobs.push(
        this.db.query(
          `
 WITH purchases AS (
 SELECT DISTINCT ON (o.id,l.catalog_item_id) o.id,o.customer_id,l.catalog_item_id,
 o.order_number AS reference,o.customer_name AS customer,o.status,o."createdAt" AS placed,
 left(l.description,150) AS product
 FROM sales_orders o JOIN sales_order_lines l ON l.sales_order_id=o.id AND l.tenant_id=o.tenant_id
 WHERE o.tenant_id=$1 AND o.customer_id IS NOT NULL AND l.catalog_item_id IS NOT NULL
 AND o.status<>'CANCELLED' AND o.cancelled_at IS NULL AND l.qty_ordered>0
 ORDER BY o.id,l.catalog_item_id,l.sequence,l.id
 ), history AS (
 SELECT *,row_number() OVER w AS n, lead(placed) OVER w AS previous,lead(placed,2) OVER w AS oldest,
 lead(status) OVER w AS prior_status,lead(status,2) OVER w AS oldest_status
 FROM purchases WINDOW w AS (PARTITION BY customer_id,catalog_item_id ORDER BY placed DESC,id DESC)
 ), forecast AS (
 SELECT *,placed+(placed-oldest)/2 AS expected FROM history
 WHERE n=1 AND status IN ('FULFILLED','CLOSED') AND prior_status IN ('FULFILLED','CLOSED')
 AND oldest_status IN ('FULFILLED','CLOSED') AND placed-previous >= interval '7 days'
 AND previous-oldest >= interval '7 days'
 AND greatest(placed-previous,previous-oldest)<=least(placed-previous,previous-oldest)*1.25
 )
 SELECT id,reference,customer,product,ARRAY[oldest,previous,placed] AS "purchaseDates",expected AS date,'REORDER' AS kind,
 round(extract(epoch FROM (placed-oldest))/172800)::int AS "intervalDays"
 FROM forecast WHERE expected BETWEEN $2 AND $3 ORDER BY expected,id,catalog_item_id LIMIT 5
 `,
          [tenant, new Date(+now - 7 * day), new Date(+now + 7 * day)],
        ),
      );
    }
    return (await Promise.all(jobs)).flat();
  }

  async notifyTenant(id: string) {
    await this.context.runWithTenant(id, async () => {
      const alerts = await this.list(
        id,
        kinds.map((k) => rules[k][0]),
      );
      for (const kind of new Set(alerts.map((a) => a.kind))) {
        const [permission, title] = rules[kind];
        // One unread prompt per category and tenant. No customer data in the bell.
        await this.bell.notifyHolders(id, permission, {
          type: `SALES_${kind}`,
          title,
          link: '/dashboard#sales-alerts',
          entityType: 'organization',
          entityId: id,
        });
      }
    });
  }

  @Cron('0 0 9 * * *', {
    name: 'sales-alerts',
    timeZone: DOCUMENT_TIME_ZONE,
    waitForCompletion: true,
  })
  async sweep() {
    const organizations = await this.context.runAsSystem(() =>
      this.db.query<{ id: string }[]>(
        'SELECT id FROM organizations WHERE suspended_at IS NULL ORDER BY id',
      ),
    );
    for (const { id } of organizations) {
      try {
        await this.notifyTenant(id);
      } catch {
        this.logger.warn('Could not evaluate sales alerts for ' + id);
      }
    }
  }
}

@Controller('sales-alerts')
export class SalesAlertsController {
  constructor(private readonly alerts: SalesAlertsService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @RequireAnyPermission(
    PERMISSIONS.QUOTE_READ,
    PERMISSIONS.INVOICE_READ,
    PERMISSIONS.SALES_ORDER_READ,
  )
  list(@CurrentUser() actor: AuthenticatedUser) {
    return this.alerts.list(actor.organizationId, actor.permissions);
  }
}
