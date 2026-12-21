import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import {
  CustomerMemoryController,
  summarizeOrders,
} from './customer-memory.controller';

const blank = { revision: 0, preferences: '', requirements: '', budget: null };
const box = { catalogId: 'one', description: 'Rigid box' };
const order = {
  id: 'recent',
  number: 'SO-1',
  date: '2026-01-01',
  currency: 'AED',
  total: 90,
  products: [box, box],
};

it('counts distinct orders, groups renamed products by catalog ID and cites the latest source', () => {
  expect(summarizeOrders([order], blank)?.suggestions).toEqual([]);
  const result = summarizeOrders(
    [
      order,
      { ...order, id: 'old', products: [{ ...box, description: 'Old name' }] },
    ],
    blank,
  );
  expect(result?.suggestions).toEqual([
    {
      description: 'Rigid box',
      orderCount: 2,
      orderId: 'recent',
      orderNumber: 'SO-1',
      matchesPreferences: false,
    },
  ]);
  expect(result?.orders[0]).not.toHaveProperty('products');
});

it('uses confirmed details for multilingual recall without changing them', () => {
  const confirmed = { ...blank, requirements: 'صندوق صلب' };
  const result = summarizeOrders([order], confirmed);
  expect(result?.suggestions[0]).toMatchObject({
    matchesPreferences: true,
    orderCount: 1,
  });
  expect(confirmed).toEqual({ ...blank, requirements: 'صندوق صلب' });
});

it('omits order history without order access and strips internal audit fields', async () => {
  const repo = {
    findOne: jest.fn().mockResolvedValue({
      companyName: 'Client',
      memory: { ...blank, savedBy: 'private' },
    }),
    query: jest.fn(),
  };
  const controller = new CustomerMemoryController(repo as never);
  const result = await controller.read(
    { organizationId: 'org', permissions: [] } as unknown as AuthenticatedUser,
    'customer',
  );
  expect(repo.findOne).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: 'customer', tenantId: 'org' } }),
  );
  expect(repo.query).not.toHaveBeenCalled();
  expect(result.history).toBeNull();
  expect(result.confirmed).toEqual(blank);
});
