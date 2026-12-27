import 'reflect-metadata';
import { ClsServiceManager } from 'nestjs-cls';
import { TenantContextService } from './common/context/tenant-context.service';
import { AppDataSource } from './database/data-source';

/**
 * Chooses who may open the platform admin area. Run on the server, because
 * nothing in the app can do it:
 *
 *   node dist/platform-admin.js add someone@example.com
 *   node dist/platform-admin.js remove someone@example.com
 *   node dist/platform-admin.js list
 */
async function main(): Promise<void> {
  const [command, rawEmail] = process.argv.slice(2);
  const email = rawEmail?.trim().toLowerCase();
  if (command !== 'list' && !(['add', 'remove'].includes(command) && email)) {
    throw new Error('Usage: platform-admin add|remove <email>, or list');
  }

  const db = await AppDataSource.initialize();
  const context = new TenantContextService(ClsServiceManager.getClsService());
  try {
    await context.runAsSystem(async () => {
      if (command === 'list') {
        const rows = await db.query<{ email: string; company: string }[]>(
          `SELECT u."email", o."name" AS company FROM "platform_admins" a ` +
            `JOIN "users" u ON u."id" = a."user_id" JOIN "organizations" o ON o."id" = u."tenant_id" ORDER BY 1`,
        );
        console.log(
          rows.map((r) => `${r.email} (${r.company})`).join('\n') ||
            'There are no platform admins.',
        );
        return;
      }
      const [user] = await db.query<{ id: string; company: string }[]>(
        `SELECT u."id", o."name" AS company FROM "users" u ` +
          `JOIN "organizations" o ON o."id" = u."tenant_id" WHERE u."email" = $1`,
        [email],
      );
      if (!user) {
        throw new Error(`Nobody has a Kerf account with ${email}`);
      }
      await db.query(
        command === 'add'
          ? `INSERT INTO "platform_admins" ("user_id") VALUES ($1) ON CONFLICT DO NOTHING`
          : `DELETE FROM "platform_admins" WHERE "user_id" = $1`,
        [user.id],
      );
      console.log(
        command === 'add'
          ? `${email} (${user.company}) is now a platform admin.`
          : `${email} (${user.company}) is no longer a platform admin.`,
      );
    });
  } finally {
    await db.destroy();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
