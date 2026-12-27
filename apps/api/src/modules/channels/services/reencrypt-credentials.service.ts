import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { TenantContextService } from '@/common/context/tenant-context.service';
import { ChannelCryptoService } from './channel-crypto.service';

/** Everything ChannelCryptoService encrypts at rest. */
const STORES = [
  ['channel_configs', 'encryptedCredentials'],
  ['ai_configs', 'encryptedCredentials'],
  ['email_accounts', 'encryptedCredentials'],
  ['payment_settings', 'encrypted_credentials'],
] as const;

/**
 * Before APP_SECRET was required, credentials could be saved under a key that
 * is in the source code. On the first start with a private one they are saved
 * again under it. After that this finds nothing to do.
 */
@Injectable()
export class ReencryptCredentialsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ReencryptCredentialsService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly crypto: ChannelCryptoService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!process.env.APP_SECRET) return;
    try {
      const count = await this.tenantContext.runAsSystem(() => this.run());
      if (count) this.logger.log(`Re-encrypted ${count} saved credentials`);
    } catch (err) {
      // They stay readable meanwhile; the next start tries again.
      this.logger.error(
        `Could not re-encrypt saved credentials: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async run(): Promise<number> {
    let count = 0;
    for (const [table, column] of STORES) {
      const rows: Array<{ id: string; secret: string }> = await this.db.query(
        `SELECT "id", "${column}" AS "secret" FROM "${table}" WHERE "${column}" IS NOT NULL`,
      );
      for (const { id, secret } of rows) {
        const fresh = this.crypto.reencrypt(secret);
        if (!fresh) continue;
        // Only if unchanged: the API and the worker both start with this.
        await this.db.query(
          `UPDATE "${table}" SET "${column}" = $1 WHERE "id" = $2 AND "${column}" = $3`,
          [fresh, id, secret],
        );
        count++;
      }
    }
    return count;
  }
}
