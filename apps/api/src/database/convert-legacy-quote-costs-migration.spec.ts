import type { QueryRunner } from 'typeorm';
import { ConvertLegacyQuoteCosts1792650000000 } from './migrations/1792650000000-ConvertLegacyQuoteCosts';

const line = {
  id: 'l1',
  type: 'product',
  description: 'Box',
  quantity: 100,
  unitPrice: 9.5,
  subtotal: 950,
  cost: {
    unitCost: 3.6725,
    totalCost: 367.25,
    materialCost: 200,
    source: 'COMPUTED',
  },
};
const section = { id: 's1', type: 'section', description: 'Boxes' };

function runner(rows: unknown[]) {
  const updates: [string, unknown][] = [];
  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    if (/^\s*SELECT/i.test(sql)) return rows;
    updates.push([params![1] as string, JSON.parse(params![0] as string)]);
    return [];
  });
  return { db: { query } as unknown as QueryRunner, updates };
}

describe('ConvertLegacyQuoteCosts', () => {
  const migration = new ConvertLegacyQuoteCosts1792650000000();

  it("restates costs in the quote's currency and leaves its prices alone", async () => {
    const { db, updates } = runner([
      { id: 'q1', items: [section, line], rate: '3.67250000' },
    ]);
    await migration.up(db);
    expect(updates).toEqual([
      [
        'q1',
        [
          section,
          {
            ...line,
            cost: {
              unitCost: 1,
              totalCost: 100,
              materialCost: 54.46,
              source: 'COMPUTED',
            },
          },
        ],
      ],
    ]);
  });

  it('leaves a quote alone when its currency has no rate', async () => {
    const { db, updates } = runner([{ id: 'q1', items: [line], rate: null }]);
    await migration.up(db);
    expect(updates).toEqual([]);
  });

  it('can be taken back', async () => {
    const forward = runner([{ id: 'q1', items: [line], rate: '3.6725' }]);
    await migration.up(forward.db);
    const back = runner([
      { id: 'q1', items: forward.updates[0][1], rate: '3.6725' },
    ]);
    await migration.down(back.db);
    expect(back.updates[0][1]).toMatchObject([
      { unitPrice: 9.5, cost: { unitCost: 3.6725, totalCost: 367.25 } },
    ]);
  });
});
