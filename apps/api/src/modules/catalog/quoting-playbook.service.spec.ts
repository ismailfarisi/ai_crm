import type { Repository } from 'typeorm';
import {
  DEFAULT_QUOTING_PLAYBOOK,
  PERMISSIONS,
  type PriceBenchmark,
} from '@saas/shared';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { QuotingPlaybookService } from './quoting-playbook.service';
import { QuotingPlaybookController } from './quoting-playbook.controller';
import type { CostingPolicy } from './entities/costing-policy.entity';
import type { ProductTemplate } from './entities/product-template.entity';
import type { Quote } from '../quotes/entities/quote.entity';

const stored: PriceBenchmark = {
  id: 'past-1',
  label: 'Cylinder set',
  kind: 'rigid_cylinder',
  customer: 'Earlier client',
  date: '2026-11',
  currency: 'AED',
  points: [{ quantity: 1000, unitPrice: 12 }],
  comparable: true,
  source: 'Sent quote',
};

describe('QuotingPlaybookService', () => {
  let policies: { findOne: jest.Mock; create: jest.Mock; save: jest.Mock };
  let quotes: { find: jest.Mock };
  let templates: { find: jest.Mock };
  let service: QuotingPlaybookService;

  beforeEach(() => {
    policies = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((row: object) => ({ ...row })),
      save: jest.fn((row: object) => Promise.resolve(row)),
    };
    quotes = { find: jest.fn().mockResolvedValue([]) };
    templates = { find: jest.fn().mockResolvedValue([]) };
    service = new QuotingPlaybookService(
      policies as unknown as Repository<CostingPolicy>,
      quotes as unknown as Repository<Quote>,
      templates as unknown as Repository<ProductTemplate>,
    );
  });

  it('falls back to the defaults when nothing is stored', async () => {
    expect(await service.get('t1')).toEqual(DEFAULT_QUOTING_PLAYBOOK);
  });

  it('replaces only the sections given', async () => {
    policies.findOne.mockResolvedValue({
      tenantId: 't1',
      quotingPlaybook: { benchmarks: [stored] },
    });
    const updated = await service.update('t1', {
      enquiries: { ownAddresses: ['shop.example'], slaDays: 3 },
    });
    expect(updated.benchmarks).toEqual([stored]);
    expect(updated.enquiries.slaDays).toBe(3);
  });

  it('adds approved templated lines as past prices, net of discount', async () => {
    quotes.find.mockResolvedValue([
      {
        id: 'q1',
        quoteNumber: 'QT-7',
        customerName: 'Acme',
        currency: 'AED',
        updatedAt: new Date('2026-12-01T00:00:00Z'),
        items: [
          {
            description: 'Cylinder',
            quantity: 500,
            unitPrice: 20,
            discount: 10,
            templateId: 'tmpl-2',
          },
          { description: 'Typed line', quantity: 1, unitPrice: 50 },
        ],
      },
    ]);
    templates.find.mockResolvedValue([
      { id: 'tmpl-2', templateKey: 'rigid-cylinder-2' },
    ]);
    const list = await service.benchmarks(
      't1',
      { ...DEFAULT_QUOTING_PLAYBOOK, benchmarks: [stored] },
      new Date('2026-12-18T00:00:00Z'),
    );
    expect(list).toHaveLength(2);
    expect(list[1]).toMatchObject({
      kind: 'rigid_cylinder',
      customer: 'Acme',
      points: [{ quantity: 500, unitPrice: 18 }],
      date: '2026-12',
    });
  });
});

describe('QuotingPlaybookController', () => {
  const playbooks = {
    get: jest.fn().mockResolvedValue({
      ...DEFAULT_QUOTING_PLAYBOOK,
      benchmarks: [stored],
    }),
    update: jest.fn(),
  };
  const controller = new QuotingPlaybookController(
    playbooks as unknown as QuotingPlaybookService,
  );
  const seller = {
    organizationId: 't1',
    permissions: [PERMISSIONS.CATALOG_READ, PERMISSIONS.CATALOG_MANAGE],
  } as unknown as AuthenticatedUser;
  const manager = {
    organizationId: 't1',
    permissions: [
      PERMISSIONS.CATALOG_READ,
      PERMISSIONS.CATALOG_MANAGE,
      PERMISSIONS.QUOTE_VIEW_COST,
    ],
  } as unknown as AuthenticatedUser;

  it('hides part costs and past prices without cost rights', async () => {
    const view = await controller.get(seller);
    expect(view.boughtInParts).toEqual([]);
    expect(view.benchmarks).toEqual([]);
    expect((await controller.get(manager)).benchmarks).toEqual([stored]);
  });

  it('lets only someone with cost rights change part costs or past prices', () => {
    expect(() => controller.update(seller, { benchmarks: [] })).toThrow(
      'needs permission to see costs',
    );
    void controller.update(manager, { benchmarks: [] });
    expect(playbooks.update).toHaveBeenCalledWith('t1', { benchmarks: [] });
  });
});
