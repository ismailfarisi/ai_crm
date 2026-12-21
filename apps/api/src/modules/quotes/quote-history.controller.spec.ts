import { ForbiddenException } from '@nestjs/common';
import { PERMISSIONS } from '@saas/shared';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import {
  QuoteHistoryController,
  rankHistory,
} from './quote-history.controller';

function row(quoteId: string, description: string, sku: string | null = null) {
  return {
    quoteId,
    description,
    sku,
    quoteNumber: null,
    version: 1,
    acceptedAt: new Date(),
    quantity: 2,
    uom: null,
    unitPrice: 0,
    currency: 'AED',
    discount: null,
  };
}

it('pins exact SKUs, then descriptions, and limits results to five distinct quotes', () => {
  const rows = [
    ...Array.from({ length: 8 }, (_, i) => row(String(i), 'Rigid cartons')),
    row('a', 'box'),
    row('b', 'case', 'BOX'),
    row('a', 'box'),
  ];
  expect(rankHistory(rows, 'box', []).map((m) => m.quoteId)).toEqual([
    'b',
    'a',
    '0',
    '1',
    '2',
  ]);
});

it('reranks multi-term synonyms ahead of partial matches and ignores unrelated products', () => {
  const rows = [
    row('1', 'gift box'),
    row('2', 'magnetic carton'),
    row('3', 'ribbon'),
  ];
  expect(rankHistory(rows, 'magnet boxes', []).map((m) => m.quoteId)).toEqual([
    '2',
    '1',
  ]);
});

const actor = {
  organizationId: 'org',
  id: 'user',
  permissions: [PERMISSIONS.AI_USE],
} as AuthenticatedUser;
function fixture() {
  const query = jest
    .fn()
    .mockResolvedValue([row('1', 'box'), row('2', 'sleeve')]);
  const generateStructured = jest.fn();
  const controller = new QuoteHistoryController(
    { query } as never,
    { generateStructured } as never,
  );
  return { query, generateStructured, controller };
}

it('requires separate permission for AI before any external or DB request', async () => {
  const { controller, query, generateStructured } = fixture();
  await expect(
    controller.search(
      { ...actor, permissions: [] },
      { query: 'box', expand: true },
    ),
  ).rejects.toThrow(ForbiddenException);
  expect(query).not.toHaveBeenCalled();
  expect(generateStructured).not.toHaveBeenCalled();
});
it('only sends the search as user content and binds the tenant to the session', async () => {
  const { controller, query, generateStructured } = fixture();
  generateStructured.mockResolvedValue({ data: { terms: ['sleeve'] } });
  const result = await controller.search(actor, { query: 'box', expand: true });
  expect(generateStructured).toHaveBeenCalledWith(
    'quote.history_terms',
    expect.objectContaining({ messages: [{ role: 'user', content: 'box' }] }),
    { organizationId: 'org', userId: 'user' },
  );
  expect(query.mock.calls[0][1][0]).toBe('org');
  expect(result.expansion).toBe('used');
  expect(result.matches.map((m) => m.quoteId)).toEqual(['1', '2']);
});
it('keeps local results when AI fails or returns malformed suggestions', async () => {
  const { controller, generateStructured } = fixture();
  generateStructured
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ data: { terms: [123] } });
  for (let i = 0; i < 2; i++) {
    const result = await controller.search(actor, {
      query: 'box',
      expand: true,
    });
    expect(result.expansion).toBe('unavailable');
    expect(result.matches.map((m) => m.quoteId)).toEqual(['1']);
  }
});
