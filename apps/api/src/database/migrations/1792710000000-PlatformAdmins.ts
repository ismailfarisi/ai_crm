import { MigrationInterface, QueryRunner } from 'typeorm';

/** Who may open the platform admin area, and which companies are suspended. */
export class PlatformAdmins1792710000000 implements MigrationInterface {
  name = 'PlatformAdmins1792710000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "organizations" ADD "suspended_at" TIMESTAMP WITH TIME ZONE`,
    );
    // No tenant_id and no row-level security: it holds nothing of a company's.
    await queryRunner.query(
      `CREATE TABLE "platform_admins" (` +
        `"user_id" uuid NOT NULL, ` +
        `"created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `CONSTRAINT "PK_platform_admins" PRIMARY KEY ("user_id"), ` +
        `CONSTRAINT "FK_platform_admins_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "platform_admins"`);
    await queryRunner.query(
      `ALTER TABLE "organizations" DROP COLUMN "suspended_at"`,
    );
  }
}
