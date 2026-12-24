import { z } from 'zod';
import {
  CHANNEL_SKILLS,
  PERMISSIONS,
  type Permission,
  type SkillOutcome,
  type SkillResolution,
} from '@saas/shared';
import type { ChannelSkill, SkillContext } from './skill.types';

/**
 * Looked up lazily, by token, when a YES arrives: the module that drafts
 * follow-ups depends on the channels module, so it cannot be injected here.
 */
export const CHASER_SENDER = 'CHASER_SENDER';

export interface ChaserSender {
  /** Sends one drafted follow-up, re-checking that it still should go. */
  send(
    tenantId: string,
    chaserId: string,
    userId: string,
  ): Promise<SkillOutcome>;
  /** The permission sending that follow-up needs, or null when it is gone. */
  permissionFor(tenantId: string, chaserId: string): Promise<Permission | null>;
}

export interface ResolvedChaserSend {
  chaserId: string;
  /** Shown back to the person in the confirmation. */
  toEmail: string;
  subject: string;
}

const slotSchema = z.object({});

/**
 * Sends a follow-up the AI drafted for an open quote or an overdue invoice.
 *
 * Never offered to the router (`surfaces` is empty): it is only reached from
 * the YES prompt that comes with the draft, so the confirmation step, with its
 * permission check, is what sends it.
 */
export class ChaserSendSkill implements ChannelSkill<ResolvedChaserSend> {
  readonly name = CHANNEL_SKILLS.CHASER_SEND;
  readonly description =
    'Send a follow-up email the AI drafted for an open quote or an overdue invoice.';
  readonly examples = ['YES (to a drafted follow-up)'];
  // Seeing quotes is the least anyone answering a quote follow-up has; the
  // sender checks the permission for the follow-up's own kind before it goes.
  readonly requiredPermissions = [PERMISSIONS.QUOTE_READ];
  readonly jsonSchema = {
    type: 'object',
    properties: {},
    additionalProperties: false,
  };
  readonly slotSchema = slotSchema;
  readonly promptVersion = 'chaser-send/1';
  readonly isMutating = true;
  readonly surfaces = [] as const;

  constructor(private readonly sender: () => ChaserSender | null) {}

  // eslint-disable-next-line @typescript-eslint/require-await
  async resolve(): Promise<SkillResolution<ResolvedChaserSend>> {
    return {
      kind: 'refused',
      reason: 'Follow-ups are sent from the message that brings the draft.',
    };
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async preview(resolved: ResolvedChaserSend): Promise<string> {
    return `Send "${resolved.subject}" to ${resolved.toEmail}?\n\nReply YES to send it, or NO to leave it.`;
  }

  async execute(
    resolved: ResolvedChaserSend,
    ctx: SkillContext,
  ): Promise<SkillOutcome> {
    const sender = this.sender();
    if (!sender) {
      throw new Error('Follow-ups cannot be sent from here.');
    }
    const needed = await sender.permissionFor(
      ctx.organizationId,
      resolved.chaserId,
    );
    if (!needed) {
      return {
        reply: 'That follow-up is no longer there, so nothing was sent.',
      };
    }
    if (!ctx.permissions.includes(needed)) {
      return { reply: 'You do not have permission to send that follow-up.' };
    }
    return sender.send(ctx.organizationId, resolved.chaserId, ctx.userId);
  }
}
