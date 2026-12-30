import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { Customer } from './entities/customer.entity';
import {
  CUSTOMER_SORT_COLUMNS,
  CustomersService,
  customerQuoteStatus,
} from './customers.service';
import { customerQuerySchema } from '@saas/shared';
import { Invoice } from '../quotes/entities/invoice.entity';
import { Quote } from '../quotes/entities/quote.entity';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';

const actor: AuthenticatedUser = {
  id: '11111111-1111-1111-1111-111111111111',
  organizationId: '22222222-2222-2222-2222-222222222222',
  email: 'admin@northwind.test',
  firstName: 'Ada',
  lastName: 'Admin',
  roles: ['admin'],
  level: 10,
  permissions: [],
  isOwner: false,
  teamId: null,
  managerId: null,
};

const customer = {
  id: '33333333-3333-3333-3333-333333333333',
  tenantId: actor.organizationId,
  companyName: 'Acme Corp',
  contactName: null,
  email: null,
  phone: null,
  addressLine1: null,
  addressLine2: null,
  city: null,
  postalCode: null,
  country: null,
  taxId: null,
  currency: 'USD',
  paymentTermsDays: 30,
  notes: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  deletedAt: null,
};

function makeService(overrides: Partial<Record<'repo', unknown>> = {}) {
  const repo = (overrides.repo ?? {
    createQueryBuilder: jest.fn(() => ({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[customer], 1]),
      getOne: jest.fn().mockResolvedValue(customer),
    })),
    create: jest.fn((c) => c),
    save: jest.fn(async (c) => c),
    softRemove: jest.fn().mockResolvedValue(undefined),
  }) as unknown as Repository<Customer>;

  return { service: new CustomersService(repo), repo };
}

describe('CustomersService', () => {
  describe('list', () => {
    it('scopes every query to the actor organization', async () => {
      const { service, repo } = makeService();
      await service.list(actor, {
        page: 1,
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'DESC',
      });

      const qb = (repo.createQueryBuilder as jest.Mock).mock.results[0].value;
      expect(qb.where).toHaveBeenCalledWith('customer.tenantId = :tenantId', {
        tenantId: actor.organizationId,
      });
    });

    it('returns paginated results', async () => {
      const { service } = makeService();
      const result = await service.list(actor, {
        page: 1,
        limit: 20,
        sortBy: 'createdAt',
        sortOrder: 'DESC',
      });

      expect(result.items).toHaveLength(1);
      expect(result.items[0].companyName).toBe('Acme Corp');
      expect(result.meta.total).toBe(1);
      expect(result.meta.totalPages).toBe(1);
    });
  });

  describe('findOne', () => {
    it('returns a customer in the same organization', async () => {
      const { service } = makeService();
      const result = await service.findOne(actor, customer.id);
      expect(result.id).toBe(customer.id);
    });

    it('throws 404 when the customer belongs to another organization', async () => {
      const repo = {
        createQueryBuilder: jest.fn(() => ({
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getOne: jest.fn().mockResolvedValue(null),
        })),
      } as unknown as Repository<Customer>;
      const { service } = makeService({ repo });

      await expect(service.findOne(actor, customer.id)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('create', () => {
    it('stamps the organization and saves', async () => {
      const { service, repo } = makeService();
      const input = {
        companyName: 'Acme Corp',
        currency: 'USD',
        paymentTermsDays: 30,
      };
      await service.create(actor, input);

      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: actor.organizationId }),
      );
      expect(repo.save).toHaveBeenCalled();
    });
  });

  describe('VAT status', () => {
    it('stores REGISTERED for a UAE customer with a TRN when none is given', async () => {
      const { service, repo } = makeService();
      await service.create(actor, {
        companyName: 'Souq LLC',
        country: 'AE',
        taxId: '100123456789012',
        currency: 'AED',
        paymentTermsDays: 30,
      } as never);
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ vatStatus: 'REGISTERED' }),
      );
    });

    it('keeps the status when only the phone changes, and ignores a null status', async () => {
      const { service, repo } = makeService();
      Object.assign(customer, {
        country: 'AE',
        taxId: '100123456789012',
        vatStatus: 'REGISTERED',
      });
      try {
        await service.update(actor, customer.id, {
          phone: '04 555 0100',
          vatStatus: null,
        } as never);
        expect(repo.save).toHaveBeenCalledWith(
          expect.objectContaining({ vatStatus: 'REGISTERED' }),
        );
      } finally {
        Object.assign(customer, {
          country: null,
          taxId: null,
          vatStatus: undefined,
        });
      }
    });

    it('saves an unrelated edit on a legacy UAE record with a free-text tax ID', async () => {
      const { service, repo } = makeService();
      Object.assign(customer, {
        country: 'AE',
        taxId: 'TRN pending',
        vatStatus: 'NOT_REGISTERED',
      });
      try {
        await service.update(actor, customer.id, {
          phone: '04 555 0100',
        } as never);
        expect(repo.save).toHaveBeenCalledWith(
          expect.objectContaining({ taxId: 'TRN pending' }),
        );
      } finally {
        Object.assign(customer, {
          country: null,
          taxId: null,
          vatStatus: undefined,
        });
      }
    });

    it('rejects a malformed TRN against the stored UAE country, and normalises a valid one', async () => {
      const { service, repo } = makeService();
      Object.assign(customer, { country: 'United Arab Emirates', taxId: null });
      try {
        await expect(
          service.update(actor, customer.id, { taxId: '12345' } as never),
        ).rejects.toBeInstanceOf(BadRequestException);
        await service.update(actor, customer.id, {
          taxId: '100-1234-5678-9012',
        } as never);
        expect(repo.save).toHaveBeenCalledWith(
          expect.objectContaining({
            taxId: '100123456789012',
            vatStatus: 'REGISTERED',
          }),
        );
      } finally {
        Object.assign(customer, {
          country: null,
          taxId: null,
          vatStatus: undefined,
        });
      }
    });
  });

  describe('remove', () => {
    it('soft-deletes a customer', async () => {
      const { service, repo } = makeService();
      await service.remove(actor, customer.id);
      expect(repo.softRemove).toHaveBeenCalledWith(customer);
    });
  });

  describe('overview', () => {
    it('owes what the receivables ageing owes, and shows an accepted quote as accepted', async () => {
      const quotes = [
        {
          id: 'q1',
          quoteNumber: 'QT-1',
          status: 'APPROVED',
          acceptedAt: new Date(),
          currency: 'AED',
          totalAmount: 100,
          createdAt: new Date(),
        },
        {
          id: 'q2',
          quoteNumber: 'QT-2',
          status: 'APPROVED',
          acceptedAt: null,
          currency: 'AED',
          totalAmount: 100,
          createdAt: new Date(),
        },
      ];
      const invoices = [
        {
          id: 'i1',
          invoiceNumber: 'INV-1',
          status: 'ISSUED',
          currency: 'AED',
          amount: 10000,
          paidAmount: 180,
          creditedAmount: 105,
          refundedAmount: 50,
          dueDate: new Date('2026-11-24'),
          issuedAt: new Date('2026-11-24'),
          voidedAt: null,
        },
        {
          id: 'i2',
          invoiceNumber: 'INV-2',
          status: 'CANCELLED',
          currency: 'AED',
          amount: 500,
          paidAmount: 0,
          creditedAmount: 0,
          refundedAmount: 0,
          dueDate: null,
          issuedAt: new Date('2026-11-24'),
          voidedAt: null,
        },
      ];
      const manager = {
        getRepository: (entity: unknown) => ({
          find: jest
            .fn()
            .mockResolvedValue(
              entity === Quote ? quotes : entity === Invoice ? invoices : [],
            ),
        }),
      };
      const repo = {
        manager,
        findOne: jest.fn().mockResolvedValue({ ...customer, currency: 'AED' }),
        createQueryBuilder: jest.fn(() => ({
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getOne: jest.fn().mockResolvedValue({ ...customer, currency: 'AED' }),
        })),
      };
      const { service } = makeService({ repo });

      const overview = await service.overview(actor, customer.id);

      expect(overview.totals.outstandingTotal).toBe(9765);
      expect(overview.invoices.map((i) => i.outstanding)).toEqual([9765, 0]);
      expect(overview.quotes.map((q) => q.status)).toEqual([
        'ACCEPTED',
        'APPROVED',
      ]);
    });

    const overviewOf = async (
      invoices: Record<string, unknown>[],
      currency = 'USD',
    ) => {
      const row = { ...customer, currency };
      const repo = {
        manager: {
          getRepository: (entity: { name: string }) => ({
            find: jest
              .fn()
              .mockResolvedValue(entity === Invoice ? invoices : []),
            findOne: jest.fn().mockResolvedValue({ baseCurrency: 'AED' }),
          }),
        },
        createQueryBuilder: jest.fn(() => ({
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          getOne: jest.fn().mockResolvedValue(row),
        })),
      };
      return makeService({ repo }).service.overview(actor, customer.id);
    };
    const invoice = (over: Record<string, unknown>) => ({
      id: 'i',
      invoiceNumber: 'INV',
      status: 'ISSUED',
      currency: 'AED',
      fxRate: 1,
      amount: 100,
      paidAmount: 0,
      creditedAmount: 0,
      refundedAmount: 0,
      issuedAt: new Date('2026-11-24'),
      voidedAt: null,
      ...over,
    });

    it('labels the totals with the currency invoiced in, not the one on the customer', async () => {
      const overview = await overviewOf([
        invoice({ amount: 4908.75, paidAmount: 2000, creditedAmount: 98.18 }),
      ]);
      expect(overview.currency).toBe('AED');
      expect(overview.totals).toMatchObject({
        invoicedTotal: 4908.75,
        outstandingTotal: 2810.57,
      });
    });

    it('adds up invoices in several currencies in the base currency, at the booked rates', async () => {
      const overview = await overviewOf([
        invoice({ amount: 1000 }),
        invoice({
          currency: 'USD',
          fxRate: 3.6725,
          amount: 100,
          paidAmount: 50,
        }),
      ]);
      expect(overview.currency).toBe('AED');
      expect(overview.totals).toMatchObject({
        invoicedTotal: 1367.25,
        outstandingTotal: 1183.63,
      });
      // Each document still shows its own currency.
      expect(overview.invoices[1]).toMatchObject({
        currency: 'USD',
        outstanding: 50,
      });
    });

    it("keeps the customer's currency while nothing is invoiced", async () => {
      expect((await overviewOf([])).currency).toBe('USD');
    });

    it('shows a revised version as replaced, never as approved', () => {
      expect(
        customerQuoteStatus({
          status: 'APPROVED',
          supersededAt: new Date(),
          acceptedAt: null,
        }),
      ).toBe('REPLACED');
      expect(
        customerQuoteStatus({ status: 'APPROVED', acceptedAt: new Date() }),
      ).toBe('ACCEPTED');
      expect(
        customerQuoteStatus({
          status: 'APPROVED',
          acceptedAt: null,
          acceptanceExpiresAt: new Date(),
        }),
      ).toBe('SENT');
      expect(customerQuoteStatus({ status: 'DRAFT' })).toBe('DRAFT');
    });
  });
});

describe('CustomersService tooling and name lookup', () => {
  it('lists the tooling a customer owns, after checking the customer is in the tenant', async () => {
    const query = jest.fn().mockResolvedValue([
      {
        tooling_id: 'tool-1',
        name: 'Foil block',
        quote_id: 'q1',
        quote_number: 'QT-2026-0001',
        created_at: new Date('2026-11-01T00:00:00Z'),
      },
    ]);
    const getOne = jest.fn().mockResolvedValue(customer);
    const repo = {
      manager: { query },
      createQueryBuilder: jest.fn(() => ({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getOne,
      })),
    };
    const { service } = makeService({ repo });

    await expect(service.tooling(actor, customer.id)).resolves.toEqual([
      {
        toolingId: 'tool-1',
        name: 'Foil block',
        quoteId: 'q1',
        quoteNumber: 'QT-2026-0001',
        createdAt: '2026-11-01T00:00:00.000Z',
      },
    ]);
    expect(query.mock.calls[0][1]).toEqual([actor.organizationId, customer.id]);

    getOne.mockResolvedValue(null);
    await expect(service.tooling(actor, 'other')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('matches a name exactly first, then by part of it with wildcards escaped', async () => {
    const calls: { sql: string; params: any }[] = [];
    const results = [[], [customer]];
    const repo = {
      createQueryBuilder: jest.fn(() => {
        const qb: any = {
          where: jest.fn((sql: string, params: any) => {
            calls.push({ sql, params });
            return qb;
          }),
          andWhere: jest.fn((sql: any, params: any) => {
            if (sql?.whereFactory) {
              const w: any = {
                where: (inner: string, p: any) => (
                  calls.push({ sql: inner, params: p }),
                  w
                ),
                orWhere: (inner: string, p: any) => (
                  calls.push({ sql: inner, params: p }),
                  w
                ),
              };
              sql.whereFactory(w);
            } else {
              calls.push({ sql: String(sql), params });
            }
            return qb;
          }),
          orderBy: jest.fn(() => qb),
          take: jest.fn(() => qb),
          getMany: jest.fn(async () => results.shift()),
        };
        return qb;
      }),
    };
    const { service } = makeService({ repo });

    await expect(
      service.matchByName(actor.organizationId, '100%_Acme'),
    ).resolves.toEqual([customer]);
    expect(calls[0].params).toEqual({ tenantId: actor.organizationId });
    expect(calls[1].params).toEqual({ term: '100%_Acme' });
    // The part match runs only because the exact one found nothing, and a
    // typed % or _ is matched literally.
    expect(calls.find((c) => c.params?.like)?.params.like).toBe(
      '%100\\%\\_Acme%',
    );
  });
});

/*
 * The web list sorts on the server now, so every column it lets you sort must
 * map to a real column here, and nothing from the query string may reach SQL.
 */
describe('CustomersService.list sorting', () => {
  function recordingService() {
    const orderBys: unknown[][] = [];
    const qb: any = new Proxy(
      {},
      {
        get: (_t, prop: string) => {
          if (prop === 'getManyAndCount') return async () => [[], 0];
          if (prop === 'orderBy' || prop === 'addOrderBy') {
            return (...args: unknown[]) => {
              if (prop === 'orderBy') orderBys.length = 0;
              orderBys.push(args);
              return qb;
            };
          }
          return () => qb;
        },
      },
    );
    const service = new CustomersService({
      createQueryBuilder: () => qb,
    } as any);
    return { service, orderBys };
  }

  it('sorts by a mapped column, blanks last, with the id breaking ties', async () => {
    const { service, orderBys } = recordingService();
    await service.list(
      actor,
      customerQuerySchema.parse({ sortBy: 'contactName', sortOrder: 'ASC' }),
    );
    expect(orderBys).toEqual([
      ['customer.contactName', 'ASC', 'NULLS LAST'],
      ['customer.id', 'ASC'],
    ]);
  });

  it('maps every sort the schema accepts', () => {
    for (const key of customerQuerySchema.shape.sortBy.unwrap().options) {
      expect(CUSTOMER_SORT_COLUMNS[key]).toMatch(/^customer\.[a-zA-Z]+$/);
    }
  });

  it('refuses a sort that is not on the list', () => {
    expect(() =>
      customerQuerySchema.parse({
        sortBy: 'companyName; DROP TABLE customers',
      }),
    ).toThrow();
    expect(() => customerQuerySchema.parse({ sortBy: 'notes' })).toThrow();
  });
});
