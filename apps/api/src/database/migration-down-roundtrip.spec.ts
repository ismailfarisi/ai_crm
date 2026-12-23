import type { QueryRunner } from 'typeorm';
import { CreateChannelCommandTables1786120000000 } from './migrations/1786120000000-CreateChannelCommandTables';
import { CreatePurchasingAndChannelConversations1786400000000 } from './migrations/1786400000000-CreatePurchasingAndChannelConversations';
import { StandardizeTenantIdColumns1787500000000 } from './migrations/1787500000000-StandardizeTenantIdColumns';

/**
 * down() of two migrations left a schema the migration before them would not
 * have built, so a later up() failed or drifted on a rolled-back database.
 * Run against a recording query runner; scripts/check-migration-roundtrip.mjs
 * runs the whole chain against Postgres in CI.
 * (Kept outside migrations/: TypeORM loads every file there as a migration.)
 */
async function record(
  migration: {
    up(q: QueryRunner): Promise<void>;
    down(q: QueryRunner): Promise<void>;
  },
  direction: 'up' | 'down',
): Promise<string[]> {
  const query = jest.fn(async () => []);
  await migration[direction]({ query } as unknown as QueryRunner);
  return query.mock.calls.map((c) => (c as unknown[])[0] as string);
}

/** Whitespace and the optional "public". schema prefix do not matter. */
const normalise = (sql: string) =>
  sql
    .replace(/"public"\./g, '')
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(')
    .replace(/ \)/g, ')')
    .trim();

const touching = (calls: string[], table: string) =>
  calls
    .filter(
      (sql) =>
        sql.includes(`"${table}"`) &&
        /^\s*(CREATE TABLE|CREATE INDEX|ALTER TABLE)/.test(sql),
    )
    .map(normalise);

describe('migration down() restores the schema it found', () => {
  it('CreatePurchasingAndChannelConversations recreates pending_channel_commands exactly as CreateChannelCommandTables created it', async () => {
    const original = touching(
      await record(new CreateChannelCommandTables1786120000000(), 'up'),
      'pending_channel_commands',
    );
    const restored = touching(
      await record(
        new CreatePurchasingAndChannelConversations1786400000000(),
        'down',
      ),
      'pending_channel_commands',
    );

    expect(original.length).toBeGreaterThan(0);
    expect(restored).toEqual(original);
  });

  it('StandardizeTenantIdColumns drops the teams index its up() created', async () => {
    const migration = new StandardizeTenantIdColumns1787500000000();
    const up = await record(migration, 'up');
    expect(
      up.some((sql) =>
        sql.includes('CREATE UNIQUE INDEX "idx_teams_tenant_name"'),
      ),
    ).toBe(true);

    const down = await record(migration, 'down');
    const dropAt = down.findIndex((sql) =>
      /DROP INDEX (IF EXISTS )?"idx_teams_tenant_name"/.test(sql),
    );
    expect(dropAt).toBeGreaterThanOrEqual(0);
    // Dropped before the column it covers is renamed back.
    const renameAt = down.findIndex((sql) =>
      sql.includes(
        'ALTER TABLE "teams" RENAME COLUMN "tenant_id" TO "organizationId"',
      ),
    );
    expect(dropAt).toBeLessThan(renameAt);
  });
});
