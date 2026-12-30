import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Brackets,
  Repository,
  type EntityManager,
  type SelectQueryBuilder,
} from 'typeorm';
import {
  type CreateCustomerInput,
  type CustomerDto,
  type CustomerOverviewDto,
  type CustomerToolingDto,
  type PaginatedResult,
  type UpdateCustomerInput,
  assertUaeTrn,
  invoicePosition,
  quoteDisplayStatus,
  resolveVatStatus,
} from '@saas/shared';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { Customer } from './entities/customer.entity';
import { Quote } from '../quotes/entities/quote.entity';
import { Invoice } from '../quotes/entities/invoice.entity';
import { SalesOrder } from '../orders/entities/sales-order.entity';
import type { CustomerQueryDto } from './dto/customer-query.dto';
import { baseCurrencyFor } from '../finance/fx';

/** The columns a customer list may be sorted by, keyed by the API's `sortBy`. */
export const CUSTOMER_SORT_COLUMNS: Record<CustomerQueryDto['sortBy'], string> =
  {
    createdAt: 'customer.createdAt',
    updatedAt: 'customer.updatedAt',
    companyName: 'customer.companyName',
    contactName: 'customer.contactName',
    city: 'customer.city',
    country: 'customer.country',
    currency: 'customer.currency',
  };

/**
 * The tooling a customer owns, read through any entity manager: the
 * customer page and the chat quote skill both need it.
 */
export async function ownedTooling(
  manager: EntityManager,
  tenantId: string,
  customerId: string,
): Promise<CustomerToolingDto[]> {
  const rows: {
    tooling_id: string;
    name: string;
    quote_id: string | null;
    quote_number: string | null;
    created_at: Date | string;
  }[] = await manager.query(
    `SELECT ct."tooling_id", t."name", ct."quote_id", q."quote_number", ct."created_at"
       FROM "customer_tooling" ct
       JOIN "catalog_tooling" t ON t."id" = ct."tooling_id" AND t."tenant_id" = ct."tenant_id" AND t."deletedAt" IS NULL
       LEFT JOIN "quotes" q ON q."id" = ct."quote_id" AND q."tenant_id" = ct."tenant_id"
      WHERE ct."tenant_id" = $1 AND ct."customer_id" = $2
      ORDER BY ct."created_at" ASC`,
    [tenantId, customerId],
  );
  return rows.map((row) => ({
    toolingId: row.tooling_id,
    name: row.name,
    quoteId: row.quote_id,
    quoteNumber: row.quote_number,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

/**
 * A quote's status on the customer's page. A version that was revised reads
 * REPLACED, whatever it was before (it can no longer be approved, sent or
 * accepted); one the customer accepted reads ACCEPTED.
 */
export function customerQuoteStatus(quote: {
  status: string;
  acceptedAt?: Date | string | null;
  acceptanceExpiresAt?: Date | string | null;
  supersededAt?: Date | string | null;
}): string {
  if (quote.supersededAt) return 'REPLACED';
  if (quote.acceptedAt) return 'ACCEPTED';
  return quoteDisplayStatus(quote);
}

@Injectable()
export class CustomersService {
  constructor(
    @InjectRepository(Customer)
    private readonly customers: Repository<Customer>,
  ) {}

  async list(
    actor: AuthenticatedUser,
    query: CustomerQueryDto,
  ): Promise<PaginatedResult<CustomerDto>> {
    const qb = this.scoped(actor);

    if (query.search) {
      const term = `%${query.search.toLowerCase()}%`;
      qb.andWhere(
        new Brackets((w) => {
          w.where('LOWER(customer.companyName) LIKE :term', { term })
            .orWhere('LOWER(customer.contactName) LIKE :term', { term })
            .orWhere('LOWER(customer.email) LIKE :term', { term })
            .orWhere('LOWER(customer.city) LIKE :term', { term });
        }),
      );
    }

    // Mapped, never interpolated: the column comes from this list, not the
    // query string. Blanks go last whichever way the list is sorted.
    const sortColumn = CUSTOMER_SORT_COLUMNS[query.sortBy];
    const [items, total] = await qb
      .orderBy(sortColumn, query.sortOrder, 'NULLS LAST')
      .addOrderBy('customer.id', 'ASC') // stable paging when sort keys tie
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();

    const totalPages = Math.max(1, Math.ceil(total / query.limit));

    return {
      items: items.map((customer) => this.toDto(customer)),
      meta: {
        total,
        page: query.page,
        limit: query.limit,
        totalPages,
        hasNextPage: query.page < totalPages,
        hasPreviousPage: query.page > 1,
      },
    };
  }

  async findOne(actor: AuthenticatedUser, id: string): Promise<CustomerDto> {
    return this.toDto(await this.findEntity(actor, id));
  }

  /**
   * One customer's whole trading history: quotes, orders, invoices, balance.
   *
   * Three narrow queries against the `customerId` each document already
   * carries, rather than the page pulling every quote and invoice in the
   * tenant and filtering them in the browser. The customer is loaded first, so
   * a request for another tenant's customer 404s before anything else is read.
   */
  async overview(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<CustomerOverviewDto> {
    const customer = await this.findEntity(actor, id);
    const tenantId = actor.organizationId;

    const [quotes, orders, invoices] = await Promise.all([
      this.customers.manager.getRepository(Quote).find({
        where: { tenantId, customerId: id },
        order: { createdAt: 'DESC' },
      }),
      this.customers.manager.getRepository(SalesOrder).find({
        where: { tenantId, customerId: id },
        order: { createdAt: 'DESC' },
      }),
      this.customers.manager.getRepository(Invoice).find({
        where: { tenantId, customerId: id },
        order: { issuedAt: 'DESC' },
      }),
    ]);

    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

    // A cancelled invoice is not owed, and neither is a voided one.
    const live = invoices.filter(
      (invoice) => invoice.status !== 'CANCELLED' && !invoice.voidedAt,
    );
    // Totals in the currency the invoices are in, which need not be the one on
    // the customer record. Several currencies cannot be added up as they are,
    // so those are converted to base at the rate each was booked at.
    const currencies = [...new Set(live.map((invoice) => invoice.currency))];
    const mixed = currencies.length > 1;
    const currency =
      (mixed ? null : (currencies[0] ?? customer.currency)) ??
      (await baseCurrencyFor(this.customers.manager, tenantId));
    const inTotals = (invoice: Invoice, amount: number) =>
      mixed ? round2(amount * (Number(invoice.fxRate) || 1)) : amount;
    const invoicedTotal = round2(
      live.reduce(
        (sum, invoice) => sum + inTotals(invoice, Number(invoice.amount ?? 0)),
        0,
      ),
    );
    // What is owed counts credit notes and refunds the way the receivables
    // ageing does: a negative balance is money owed back to the customer and
    // nets off what they owe on other invoices.
    const owedOn = (invoice: Invoice) =>
      invoice.status === 'CANCELLED' || invoice.voidedAt
        ? 0
        : invoicePosition({
            amount: Number(invoice.amount ?? 0),
            paidAmount: Number(invoice.paidAmount ?? 0),
            creditedAmount: Number(invoice.creditedAmount ?? 0),
            refundedAmount: Number(invoice.refundedAmount ?? 0),
          }).balance;
    const outstandingTotal = round2(
      live.reduce(
        (sum, invoice) => sum + inTotals(invoice, owedOn(invoice)),
        0,
      ),
    );

    return {
      customerId: customer.id,
      currency,
      quotes: quotes.map((quote) => ({
        id: quote.id,
        number: quote.quoteNumber,
        status: customerQuoteStatus(quote),
        currency: quote.currency,
        amount: Number(quote.totalAmount ?? 0),
        date: quote.createdAt.toISOString(),
      })),
      orders: orders.map((order) => ({
        id: order.id,
        number: order.orderNumber,
        status: order.status,
        currency: order.currency,
        amount: Number(order.totalAmount ?? 0),
        date: order.createdAt.toISOString(),
      })),
      invoices: invoices.map((invoice) => ({
        id: invoice.id,
        number: invoice.invoiceNumber,
        status: invoice.status,
        currency: invoice.currency,
        amount: Number(invoice.amount ?? 0),
        outstanding: owedOn(invoice),
        date: invoice.issuedAt.toISOString(),
      })),
      totals: {
        quotesSent: quotes.length,
        quotesAccepted: quotes.filter((quote) => quote.acceptedAt !== null)
          .length,
        ordersPlaced: orders.length,
        invoicedTotal,
        outstandingTotal,
        lastOrderedAt: orders[0]?.createdAt.toISOString() ?? null,
      },
    };
  }

  /**
   * The reusable tooling the customer has already paid for, oldest first.
   * The customer is checked first, so another tenant's id is a 404.
   */
  async tooling(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<CustomerToolingDto[]> {
    await this.findEntity(actor, id);
    return ownedTooling(this.customers.manager, actor.organizationId, id);
  }

  /**
   * Customers a free-typed name could mean, for a chat skill that was told
   * "quote Acme". An exact name (ignoring case) wins outright; otherwise
   * every company or contact name containing it, at most `limit`. Tenant
   * scoped like every other read here.
   */
  async matchByName(
    tenantId: string,
    name: string,
    limit = 5,
  ): Promise<Customer[]> {
    const term = name.trim();
    if (!term) return [];
    const base = () =>
      this.customers
        .createQueryBuilder('customer')
        .where('customer.tenantId = :tenantId', { tenantId });
    const exact = await base()
      .andWhere('LOWER(customer.companyName) = LOWER(:term)', { term })
      .orderBy('customer.createdAt', 'ASC')
      .take(limit)
      .getMany();
    if (exact.length) return exact;
    const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return base()
      .andWhere(
        new Brackets((w) => {
          w.where('customer.companyName ILIKE :like', { like }).orWhere(
            'customer.contactName ILIKE :like',
            { like },
          );
        }),
      )
      .orderBy('customer.companyName', 'ASC')
      .take(limit)
      .getMany();
  }

  /** The ids of the tooling a customer owns, for costing their next quote. */
  async ownedToolingIds(
    tenantId: string,
    customerId: string,
  ): Promise<string[]> {
    return (
      await ownedTooling(this.customers.manager, tenantId, customerId)
    ).map((row) => row.toolingId);
  }

  async create(
    actor: AuthenticatedUser,
    input: CreateCustomerInput,
  ): Promise<CustomerDto> {
    const customer = this.customers.create({
      ...(input as object),
      tenantId: actor.organizationId,
      vatStatus: resolveVatStatus(null, input),
    } as Partial<Customer>);

    const saved = await this.customers.save(customer);
    return this.findOne(actor, saved.id);
  }

  async update(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateCustomerInput,
  ): Promise<CustomerDto> {
    const customer = await this.findEntity(actor, id);
    let taxId = customer.taxId;
    // The schema only sees the patch; here we see the record it lands on.
    // A legacy record with a free-text tax ID stays saveable until its
    // country or tax ID is edited.
    if (input.country !== undefined || input.taxId !== undefined) {
      const country =
        input.country !== undefined ? input.country : customer.country;
      taxId = input.taxId !== undefined ? input.taxId : customer.taxId;
      try {
        taxId = assertUaeTrn(country, taxId);
      } catch (e) {
        throw new BadRequestException((e as Error).message);
      }
    }
    const vatStatus = resolveVatStatus(customer, input);
    Object.assign(customer, input, { taxId, vatStatus });
    await this.customers.save(customer);
    return this.findOne(actor, customer.id);
  }

  async remove(actor: AuthenticatedUser, id: string): Promise<void> {
    const customer = await this.findEntity(actor, id);
    await this.customers.softRemove(customer);
  }

  /** Every query starts here: customers are org-wide, so the tenant filter is all. */
  private scoped(actor: AuthenticatedUser): SelectQueryBuilder<Customer> {
    return this.customers
      .createQueryBuilder('customer')
      .where('customer.tenantId = :tenantId', {
        tenantId: actor.organizationId,
      });
  }

  private async findEntity(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<Customer> {
    const customer = await this.scoped(actor)
      .andWhere('customer.id = :id', { id })
      .getOne();

    if (!customer) {
      // Same 404 whether it doesn't exist or belongs to another org.
      throw new NotFoundException('Customer not found');
    }
    return customer;
  }

  private toDto(customer: Customer): CustomerDto {
    return {
      id: customer.id,
      companyName: customer.companyName,
      contactName: customer.contactName,
      email: customer.email,
      phone: customer.phone,
      companyNameAr: customer.companyNameAr ?? null,
      addressLine1: customer.addressLine1,
      addressLine2: customer.addressLine2,
      city: customer.city,
      postalCode: customer.postalCode,
      addressAr: customer.addressAr ?? null,
      country: customer.country,
      taxId: customer.taxId,
      emirate: customer.emirate,
      vatStatus: customer.vatStatus,
      legalIdType: customer.legalIdType ?? null,
      legalId: customer.legalId ?? null,
      legalIdAuthority: customer.legalIdAuthority ?? null,
      currency: customer.currency,
      paymentTermsDays: customer.paymentTermsDays,
      documentLanguage: customer.documentLanguage ?? null,
      notes: customer.notes,
      createdAt: customer.createdAt.toISOString(),
      updatedAt: customer.updatedAt.toISOString(),
    };
  }
}
