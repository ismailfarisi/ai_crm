import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { z } from 'zod';
import { notSuspended } from '@/modules/organizations/suspension';
import { Public } from '@/common/decorators';
import { TenantContextService } from '@/common/context/tenant-context.service';
import {
  EmailAccount,
  EmailProviderType,
  EmailSyncStatus,
} from '../entities/email-account.entity';
import { EmailSyncService } from '../email-sync.service';
import { GmailClientService } from './gmail-client.service';

const active = {
  providerType: EmailProviderType.GMAIL_OAUTH,
  syncStatus: EmailSyncStatus.ACTIVE,
  tenantId: notSuspended(),
};
const payload = z.object({
  emailAddress: z.string().email(),
  historyId: z.union([z.number(), z.string()]),
});

@Controller('email/gmail')
export class GmailPushController {
  private readonly logger = new Logger(GmailPushController.name);
  private readonly jwt = new JwtService();
  private certs: Record<string, string> = {};
  private freshUntil = 0;
  constructor(
    private config: ConfigService,
    private context: TenantContextService,
    @InjectRepository(EmailAccount) private accounts: Repository<EmailAccount>,
    private client: GmailClientService,
    private sync: EmailSyncService,
  ) {}

  @Cron('0 15 * * * *')
  async renew() {
    const topic = this.config.get<string>('google.pushTopic');
    if (
      !topic ||
      !this.config.get('google.pushAudience') ||
      !this.config.get('google.pushServiceAccount')
    )
      return;
    const accounts = await this.context.runAsSystem(() =>
      this.accounts.find({ where: active }),
    );
    for (const account of accounts) {
      if ((this.renewAfter.get(account.id) ?? 0) > Date.now()) continue;
      try {
        await this.context.runWithTenant(account.tenantId, () =>
          this.client.watchInbox(account, topic),
        );
        this.renewAfter.set(account.id, Date.now() + 23 * 3600000);
      } catch {
        this.logger.warn(
          'Gmail watch renewal failed. Polling remains enabled.',
        );
      }
    }
  }
  private readonly renewAfter = new Map<string, number>();

  private async authenticate(header: string) {
    const audience = this.config.get<string>('google.pushAudience');
    const email = this.config.get<string>('google.pushServiceAccount');
    if (!audience || !email || !this.config.get('google.pushTopic'))
      throw new NotFoundException();
    const token = header.match(/^Bearer (\S+)$/)?.[1];
    if (!token) throw new UnauthorizedException();
    const kid = this.jwt.decode<{ header: { kid: string } }>(token, {
      complete: true,
    })?.header?.kid;
    if (!kid || typeof kid !== 'string') throw new UnauthorizedException();
    if (Date.now() >= this.freshUntil) {
      const response = await fetch(
        'https://www.googleapis.com/oauth2/v1/certs',
        { signal: AbortSignal.timeout(5000) },
      );
      if (!response.ok) throw new UnauthorizedException();
      this.certs = await response.json();
      this.freshUntil = Date.now() + 300000;
    }
    if (!Object.hasOwn(this.certs, kid)) throw new UnauthorizedException();
    try {
      const claims = await this.jwt.verifyAsync(token, {
        publicKey: this.certs[kid],
        algorithms: ['RS256'],
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        audience,
      });
      if (
        claims.email !== email ||
        claims.email_verified !== true ||
        !claims.exp
      )
        throw new UnauthorizedException();
    } catch {
      throw new UnauthorizedException();
    }
  }

  @Public()
  @Post('push')
  @HttpCode(204)
  async push(
    @Headers('authorization') header = '',
    @Body() body: { message?: { data?: string } },
  ) {
    await this.authenticate(header);
    let event: z.infer<typeof payload>;
    try {
      event = payload.parse(
        JSON.parse(
          Buffer.from(body.message?.data ?? '', 'base64url').toString('utf8'),
        ),
      );
    } catch {
      throw new BadRequestException();
    }
    // The event is a wake-up only. Never advance a cursor from webhook data.
    const accounts = await this.context.runAsSystem(() =>
      this.accounts.find({
        where: { ...active, emailAddress: event.emailAddress },
      }),
    );
    for (const account of accounts) {
      await this.context.runWithTenant(account.tenantId, () =>
        this.sync.syncAccount(account),
      );
    }
  }
}
