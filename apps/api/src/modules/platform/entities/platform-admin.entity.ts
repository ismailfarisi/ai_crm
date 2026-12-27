import { CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/**
 * Someone who runs Kerf, not a role inside a company.
 *
 * Nothing in the API writes this table, so no request, however privileged the
 * company owner behind it, can make a platform admin. Rows come from the
 * `platform-admin` command, run on the server (`src/platform-admin.ts`).
 */
@Entity('platform_admins')
export class PlatformAdmin {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
