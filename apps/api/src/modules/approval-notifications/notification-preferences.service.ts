import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import {
  NOTIFICATION_CHANNELS,
  PERMISSIONS,
  type NotificationChannel,
  type NotificationPreferencesView,
  type OrgNotificationPreferencesPayload,
  type Permission,
  type UserNotificationPreferencesPayload,
} from '@saas/shared';
import { StaffChannelIdentity } from '../channels/entities/staff-channel-identity.entity';
import { NotificationPreference } from './entities/notification-preference.entity';
import {
  effectivePreferences,
  orgDefaultFrom,
  userPrefsFrom,
} from './approval-notice.logic';

@Injectable()
export class NotificationPreferencesService {
  constructor(
    @InjectRepository(NotificationPreference)
    private readonly prefs: Repository<NotificationPreference>,
    @InjectRepository(StaffChannelIdentity)
    private readonly identities: Repository<StaffChannelIdentity>,
  ) {}

  async view(
    tenantId: string,
    userId: string,
    permissions: readonly Permission[],
  ): Promise<NotificationPreferencesView> {
    const [own, org, linked] = await Promise.all([
      this.prefs.findOne({ where: { tenantId, userId } }),
      this.prefs.findOne({ where: { tenantId, userId: IsNull() } }),
      this.identities.find({
        where: { organizationId: tenantId, userId },
        select: { provider: true },
      }),
    ]);
    return {
      own: own ? userPrefsFrom(own) : null,
      orgDefault: orgDefaultFrom(org),
      effective: effectivePreferences(own, org),
      linkedChats: [...new Set(linked.map((i) => i.provider))],
      canEditOrgDefault: permissions.includes(PERMISSIONS.ORG_UPDATE),
    };
  }

  async saveOwn(
    tenantId: string,
    userId: string,
    input: UserNotificationPreferencesPayload,
    permissions: readonly Permission[],
  ): Promise<NotificationPreferencesView> {
    const existing = await this.prefs.findOne({ where: { tenantId, userId } });
    await this.prefs.save({ ...(existing ?? {}), tenantId, userId, ...input });
    return this.view(tenantId, userId, permissions);
  }

  /**
   * Called when the user links a chat (WhatsApp, Telegram) to their account.
   * Someone who links a chat expects approval requests there, so when they
   * have never chosen their own channels, their row is created from the
   * organisation default with CHAT added (their other channels kept). A
   * choice they made themselves is left alone.
   *
   * ENABLED: CHAT was just turned on. ALREADY: it was on already.
   * OWN_CHOICE: they chose channels without CHAT; nothing changed.
   */
  async turnOnChatForNewLink(
    tenantId: string,
    userId: string,
  ): Promise<'ENABLED' | 'ALREADY' | 'OWN_CHOICE'> {
    const own = await this.prefs.findOne({ where: { tenantId, userId } });
    if (own) {
      return own.approvalChannels.includes('CHAT') ? 'ALREADY' : 'OWN_CHOICE';
    }
    const org = await this.prefs.findOne({
      where: { tenantId, userId: IsNull() },
    });
    const base = effectivePreferences(null, org);
    if (
      base.approvalChannels.includes('CHAT') &&
      base.outcomeChannels.includes('CHAT')
    ) {
      return 'ALREADY';
    }
    const withChat = (list: readonly NotificationChannel[]) =>
      NOTIFICATION_CHANNELS.filter((c) => c === 'CHAT' || list.includes(c));
    await this.prefs.save(
      this.prefs.create({
        tenantId,
        userId,
        ...base,
        approvalChannels: withChat(base.approvalChannels),
        outcomeChannels: withChat(base.outcomeChannels),
      }),
    );
    return 'ENABLED';
  }

  /** Back to the organisation default. */
  async resetOwn(
    tenantId: string,
    userId: string,
    permissions: readonly Permission[],
  ): Promise<NotificationPreferencesView> {
    await this.prefs.delete({ tenantId, userId });
    return this.view(tenantId, userId, permissions);
  }

  async saveOrgDefault(
    tenantId: string,
    userId: string,
    input: OrgNotificationPreferencesPayload,
    permissions: readonly Permission[],
  ): Promise<NotificationPreferencesView> {
    const existing = await this.prefs.findOne({
      where: { tenantId, userId: IsNull() },
    });
    await this.prefs.save({
      ...(existing ?? {}),
      tenantId,
      userId: null,
      ...input,
    });
    return this.view(tenantId, userId, permissions);
  }
}
