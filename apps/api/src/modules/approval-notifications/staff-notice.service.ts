import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { NotificationType, Permission } from '@saas/shared';
import type { AppConfig } from '@/config/configuration';
import { ChannelsService } from '../channels/channels.service';
import { ChannelProviderType } from '../channels/entities/channel-config.entity';
import { NOTICE_PROMPT_SLOT } from '../channels/services/approval-reply.service';
import { NotificationPreference } from './entities/notification-preference.entity';
import { approvalRecipients } from './approval-recipients';
import { effectivePreferences, quietUntil } from './approval-notice.logic';

/** Chats that can carry a staff notice; email channels are customer-facing. */
const CHAT_PROVIDERS = [
  ChannelProviderType.TELEGRAM,
  ChannelProviderType.WHATSAPP_META,
];
/** Who these notices are sent as, on the channel message log. */
const CHAT_SENDER = 'system:staff-notice';
/** A YES to a notice is accepted for a day, like an approval prompt. */
const PROMPT_TTL_MS = 24 * 60 * 60 * 1000;

export interface StaffNotice {
  type: NotificationType;
  title: string;
  body?: string | null;
  /** In-app path, such as /quotes/<id>. */
  link?: string | null;
  entityType?: string | null;
  entityId?: string | null;
}

/**
 * A YES-or-NO the notice asks on chat. YES runs `skillName`'s own `execute`
 * with `resolved`, through the same confirmation step as a typed command, so
 * permissions are checked again at that moment.
 */
export interface StaffNoticePrompt {
  skillName: string;
  resolved: unknown;
  /** The line under the notice, e.g. "Reply YES to send it, or NO to leave it." */
  ask: string;
}

/**
 * Tells the people who can act on something that it is waiting for them: a
 * bell item for each, and a message on the staff chat they linked when their
 * approval notices go to chat. Chat is skipped in someone's quiet hours; the
 * bell is always written.
 *
 * Never fails the work that called it: a notice that cannot be delivered is
 * logged and dropped.
 */
@Injectable()
export class StaffNoticeService {
  private readonly logger = new Logger(StaffNoticeService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly channels: ChannelsService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async notify(
    tenantId: string,
    permissions: readonly Permission[],
    notice: StaffNotice,
    prompt?: StaffNoticePrompt,
  ): Promise<{ bell: number; chat: number }> {
    const result = { bell: 0, chat: 0 };
    let recipients: string[];
    try {
      recipients = await approvalRecipients(
        this.dataSource.manager,
        tenantId,
        permissions,
      );
    } catch (err) {
      this.logger.warn(`Could not find who to tell: ${message(err)}`);
      return result;
    }
    for (const userId of recipients) {
      try {
        await this.dataSource.query(
          `INSERT INTO "notifications" ("tenant_id", "user_id", "type", "title", "body", "link", "entity_type", "entity_id")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT DO NOTHING`,
          [
            tenantId,
            userId,
            notice.type,
            notice.title.slice(0, 200),
            notice.body ?? null,
            notice.link ?? null,
            notice.entityType ?? null,
            notice.entityId ?? null,
          ],
        );
        result.bell++;
        if (await this.sendChat(tenantId, userId, notice, prompt))
          result.chat++;
      } catch (err) {
        this.logger.warn(`Could not tell user ${userId}: ${message(err)}`);
      }
    }
    return result;
  }

  private async sendChat(
    tenantId: string,
    userId: string,
    notice: StaffNotice,
    prompt?: StaffNoticePrompt,
  ): Promise<boolean> {
    const prefs = await this.preferencesFor(tenantId, userId);
    if (!prefs.approvalChannels.includes('CHAT')) return false;
    if (quietUntil(prefs, new Date())) return false;

    const identities: Array<{
      provider: ChannelProviderType;
      identifier: string;
    }> = await this.dataSource.query(
      `SELECT i."provider", i."identifier"
           FROM "staff_channel_identities" i
           JOIN "channel_configs" c
             ON c."organizationId" = i."organizationId" AND c."provider"::text = i."provider"::text
          WHERE i."organizationId" = $1 AND i."userId" = $2
            AND i."provider"::text = ANY($3::text[]) AND c."isEnabled"`,
      [tenantId, userId, CHAT_PROVIDERS],
    );
    let sent = false;
    for (const identity of identities) {
      const asking = prompt
        ? await this.openPrompt(tenantId, userId, identity, notice, prompt)
        : false;
      const lines = [notice.title];
      if (notice.body) lines.push(notice.body);
      if (asking) lines.push(prompt!.ask);
      const link = this.absolute(notice.link ?? null);
      if (link) lines.push(link);
      await this.channels.sendMessage(tenantId, CHAT_SENDER, {
        provider: identity.provider,
        recipient: identity.identifier,
        body: lines.join('\n'),
      });
      sent = true;
    }
    return sent;
  }

  /**
   * Opens the conversation a YES or NO lands in. Not when the person is in
   * the middle of another command or another prompt is open: a bare YES
   * could then mean either, so they decide in the app instead.
   */
  private async openPrompt(
    tenantId: string,
    userId: string,
    identity: { provider: ChannelProviderType; identifier: string },
    notice: StaffNotice,
    prompt: StaffNoticePrompt,
  ): Promise<boolean> {
    const live: Array<{ id: string }> = await this.dataSource.query(
      `SELECT "id" FROM "channel_conversations"
        WHERE "organization_id" = $1 AND "provider"::text = $2 AND "sender_identifier" = $3
          AND "status"::text IN ('COLLECTING', 'AWAITING_CONFIRM') AND "expires_at" > now()`,
      [tenantId, identity.provider, identity.identifier],
    );
    if (live.length) return false;
    await this.dataSource.query(
      `INSERT INTO "channel_conversations"
         ("organization_id", "user_id", "provider", "sender_identifier", "skill_name", "slots", "status", "pending_question", "expires_at")
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'AWAITING_CONFIRM', $7, $8)`,
      [
        tenantId,
        userId,
        identity.provider,
        identity.identifier,
        prompt.skillName,
        JSON.stringify({
          _resolved: prompt.resolved,
          [NOTICE_PROMPT_SLOT]: true,
        }),
        notice.title.slice(0, 500),
        new Date(Date.now() + PROMPT_TTL_MS),
      ],
    );
    return true;
  }

  private async preferencesFor(tenantId: string, userId: string) {
    const rows = await this.dataSource.manager
      .createQueryBuilder(NotificationPreference, 'p')
      .where('p.tenant_id = :tenantId', { tenantId })
      .andWhere('(p.user_id = :userId OR p.user_id IS NULL)', { userId })
      .getMany();
    return effectivePreferences(
      rows.find((r) => r.userId === userId),
      rows.find((r) => r.userId === null),
    );
  }

  private absolute(link: string | null): string | null {
    if (!link) return null;
    if (/^https?:\/\//.test(link)) return link;
    return `${this.config.get('publicWebUrl', { infer: true })}${link}`;
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
