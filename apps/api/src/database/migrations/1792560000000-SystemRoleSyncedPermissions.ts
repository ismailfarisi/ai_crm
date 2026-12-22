import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The boot sync used to overwrite every system role with its code definition,
 * undoing hand edits. It now applies only what the definition changed since
 * the last sync, which it records here. Until this release every boot reset
 * the roles to the definition, so a role's current permissions are taken as
 * the definition it was last synced to.
 */
export class SystemRoleSyncedPermissions1792560000000
  implements MigrationInterface
{
  async up(db: QueryRunner): Promise<void> {
    await db.query(
      'ALTER TABLE "roles" ADD COLUMN "syncedPermissions" text array',
    );
    await db.query(`
      UPDATE "roles" r
         SET "syncedPermissions" = COALESCE(
               (SELECT array_agg(p."key" ORDER BY p."key")
                  FROM "role_permissions" rp
                  JOIN "permissions" p ON p."id" = rp."permissionId"
                 WHERE rp."roleId" = r."id"),
               '{}')
       WHERE r."isSystem" = true
         AND r."grantsAllPermissions" = false
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE "roles" DROP COLUMN "syncedPermissions"');
  }
}
