import {
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Put,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  PERMISSIONS,
  customerMemorySchema,
  type CustomerMemory,
  type CustomerMemoryInput,
  type MemoryOrder,
} from '@saas/shared';
import { CurrentUser, RequirePermissions } from '@/common/decorators';
import { zodBody } from '@/common/pipes/zod-validation.pipe';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { semanticScores } from '../quotes/quote-embeddings';
import { Customer } from './entities/customer.entity';

type OrderRow = MemoryOrder & {
  products: { catalogId: string | null; description: string }[];
};

// Rows are newest first. Count each product once per order and retain the
// latest source. Inferred matches never write into confirmed memory.
export function summarizeOrders(
  rows: OrderRow[],
  confirmed: CustomerMemoryInput,
): CustomerMemory['history'] {
  const products = new Map<
    string,
    {
      description: string;
      orders: Set<string>;
      orderId: string;
      orderNumber: string;
    }
  >();
  for (const row of rows) {
    for (const product of row.products) {
      const description = product.description.trim();
      if (!description) continue;
      const key =
        product.catalogId ??
        'text:' + description.toLowerCase().replace(/\s+/g, ' ');
      const entry = products.get(key) ?? {
        description,
        orders: new Set<string>(),
        orderId: row.id,
        orderNumber: row.number,
      };
      entry.orders.add(row.id);
      products.set(key, entry);
    }
  }
  const entries = [...products.values()];
  const descriptions = entries.map((e) => e.description);
  const preferences = semanticScores(confirmed.preferences, descriptions);
  const needs = semanticScores(confirmed.requirements, descriptions);
  const suggestions = entries
    .map(({ description, orders, orderId, orderNumber }, i) => ({
      description,
      orderId,
      orderNumber,
      orderCount: orders.size,
      matchesPreferences: Math.max(preferences[i], needs[i]) >= 0.65,
    }))
    .filter((p) => p.orderCount > 1 || p.matchesPreferences)
    .sort(
      (a, b) =>
        b.orderCount - a.orderCount ||
        Number(b.matchesPreferences) - Number(a.matchesPreferences),
    )
    .slice(0, 5);
  return {
    orders: rows.map(({ id, number, date, total, currency }) => ({
      id,
      number,
      date,
      total,
      currency,
    })),
    suggestions,
  };
}

@Controller('customers/:id/memory')
export class CustomerMemoryController {
  constructor(
    @InjectRepository(Customer)
    private readonly customers: Repository<Customer>,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions(PERMISSIONS.CUSTOMER_READ)
  async read(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CustomerMemory> {
    const customer = await this.customers.findOne({
      where: { id, tenantId: actor.organizationId },
      select: { id: true, companyName: true, memory: true },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    const m = customer.memory;
    const confirmed = {
      revision: m?.revision ?? 0,
      preferences: m?.preferences ?? '',
      requirements: m?.requirements ?? '',
      budget: m?.budget ?? null,
    };
    let history: CustomerMemory['history'] = null;
    if (actor.permissions.includes(PERMISSIONS.SALES_ORDER_READ)) {
      const rows = await this.customers.query<OrderRow[]>(
        `
 SELECT o.id, o.order_number AS number, o."createdAt" AS date,
 o.currency, o.total_amount::float8 AS total,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('catalogId',p.catalog_item_id,'description',p.description))
 FROM (SELECT catalog_item_id, left(description,512) AS description FROM sales_order_lines
 WHERE tenant_id=$1 AND sales_order_id=o.id ORDER BY sequence,id LIMIT 50) p),'[]'::jsonb) AS products
 FROM sales_orders o WHERE o.tenant_id=$1 AND o.customer_id=$2
 AND o.status <> 'CANCELLED' AND o.cancelled_at IS NULL
 ORDER BY o."createdAt" DESC,o.id LIMIT 10`,
        [actor.organizationId, id],
      );
      history = summarizeOrders(rows, confirmed);
    }
    return {
      companyName: customer.companyName,
      confirmed,
      savedAt: m?.savedAt ?? null,
      history,
    };
  }

  @Put()
  @RequirePermissions(PERMISSIONS.CUSTOMER_READ, PERMISSIONS.CUSTOMER_UPDATE)
  async save(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zodBody(customerMemorySchema)) input: CustomerMemoryInput,
  ) {
    const memory = {
      ...input,
      revision: input.revision + 1,
      savedAt: new Date().toISOString(),
      savedBy: actor.id,
    };
    const result = await this.customers
      .createQueryBuilder()
      .update(Customer)
      .set({ memory })
      .where('id = :id AND tenant_id = :tenant AND "deletedAt" IS NULL', {
        id,
        tenant: actor.organizationId,
      })
      .andWhere("COALESCE((customer_memory->>'revision')::int,0) = :revision", {
        revision: input.revision,
      })
      .execute();
    if (!result.affected) {
      if (
        !(await this.customers.existsBy({ id, tenantId: actor.organizationId }))
      )
        throw new NotFoundException('Customer not found');
      throw new ConflictException(
        'Customer memory changed. Reload before saving.',
      );
    }
    return { revision: memory.revision };
  }
}
