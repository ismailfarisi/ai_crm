import type { MigrationInterface, QueryRunner } from 'typeorm';

export class BusinessAgent1792540000000 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE agent_routines (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), tenant_id uuid NOT NULL,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name varchar(80) NOT NULL, plan jsonb NOT NULL, cadence text NOT NULL
          CHECK (cadence IN ('suggested','manual','daily','heartbeat','paused')),
        next_run timestamptz, fingerprint text, failures integer NOT NULL DEFAULT 0,
        created_at timestamptz DEFAULT now(), UNIQUE(tenant_id,user_id,plan)
      );
      CREATE INDEX agent_due ON agent_routines(next_run) WHERE next_run IS NOT NULL;
      CREATE TABLE agent_memories (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), tenant_id uuid NOT NULL,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        note varchar(400) NOT NULL, created_at timestamptz DEFAULT now(),
        UNIQUE(tenant_id,user_id,note)
      );
      CREATE TABLE agent_runs (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), tenant_id uuid NOT NULL,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        plan jsonb NOT NULL, source text NOT NULL, elapsed_ms integer NOT NULL,
        ok boolean NOT NULL, rating boolean, created_at timestamptz DEFAULT now()
      );
      CREATE INDEX agent_recent ON agent_runs(tenant_id,user_id,created_at DESC);
    `);
    for (const table of ['agent_routines', 'agent_memories', 'agent_runs']) {
      await db.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
        CREATE POLICY tenant_isolation_policy ON ${table} FOR ALL
        USING (current_setting('app.bypass_rls', true) = 'on' OR
          tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)`);
    }
  }
  async down(db: QueryRunner) {
    await db.query('DROP TABLE agent_runs,agent_memories,agent_routines');
  }
}
