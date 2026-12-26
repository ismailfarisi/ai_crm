import { JobFollowUpService } from './job-follow-up.service';
import { BusinessService } from '../business/business.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { In, IsNull, LessThan, MoreThan, Not, Repository } from 'typeorm';
import {
  PERMISSIONS,
  CHANNEL_CONVERSATION_TTL_MS,
  CHANNEL_SKILLS,
  type ChannelSkillName,
} from '@saas/shared';
import { StaffChannelIdentity } from '../entities/staff-channel-identity.entity';
import { ChannelLinkCode } from '../entities/channel-link-code.entity';
import { ChannelConversation } from '../entities/channel-conversation.entity';
import { ChannelProviderType } from '../entities/channel-config.entity';
import { AuditService } from '../../audit/audit.service';
import { RbacService } from '../../rbac/rbac.service';
import { SkillRegistry } from '../skills/skill.registry';
import {
  ApprovalReplyService,
  approvalSlotOf,
  NOTICE_PROMPT_SLOT,
  parseApprovalReply,
} from './approval-reply.service';
import {
  AiUnavailableError,
  SkillRouterService,
} from '../skills/skill-router.service';
import type { ChannelSkill, SkillContext } from '../skills/skill.types';
import type { InboundMedia } from '../interfaces/channel-driver.interface';
import { ModuleRef } from '@nestjs/core';
import { BILL_CAPTURE_MAX_BYTES } from '@saas/shared';
import type { ChannelsService } from '../channels.service';
import { CHANNEL_SENDER } from '../skills/channel-sender.token';
import { AiNotConfiguredException } from '../../ai/interfaces/ai-provider.interface';
import { AiBudgetExceededException } from '../../ai/exceptions/ai-budget-exceeded.exception';
import { VOICE_MAX_BYTES } from '../../ai/providers/voice-transcription';
import { AiService } from '../../ai/ai.service';
import { ChannelAgentRunner } from '../agents/channel-agent-runner';
import type { ChannelAgent } from '../entities/channel-agent.entity';
import { ChannelAgentService } from './channel-agent.service';
import { NotificationPreferencesService } from '../../approval-notifications/notification-preferences.service';

export interface ChannelCommandResult {
  handled: boolean;
  privateReply?: boolean;
  userId?: string;
  reply?: { body: string };
}

/**
 * How the webhook that carried a message was established. `signed: false`
 * means the provider's signature could not be checked because no secret is
 * configured yet; `sharedChat` means the sender id names a group, not a person.
 */
export interface InboundDelivery {
  signed?: boolean;
  sharedChat?: boolean;
  /** The person tapped a button instead of writing. */
  buttonId?: string;
}

/** Sent to a linked staff member whose command arrived on an unsigned webhook. */
export const UNSIGNED_STAFF_NOTICE =
  'Staff commands on this channel are paused until an admin adds the webhook secret in Settings → Channels. Nothing was done.';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const CODE_LENGTH = 8;
const LINK_CODE_TTL_MS = 15 * 60 * 1000;

const AFFIRMATIVE_REPLIES = new Set([
  'yes',
  'y',
  'confirm',
  'approve',
  'ok',
  'okay',
  'go ahead',
  'do it',
  'sure',
]);
const NEGATIVE_REPLIES = new Set([
  'no',
  'n',
  'cancel',
  'stop',
  'nevermind',
  'never mind',
  "don't",
  'dont',
]);

/** Reserved slot key holding a skill's resolved value between preview and execution. */
const RESOLVED_KEY = '_resolved';
/** Changes one message asked for, still to be confirmed after this one. */
const QUEUE_KEY = '_queue';

/** What a plain "approve <number>" or "reject <number>: reason" asks for. */
export interface PlainQuoteCommand {
  action: 'APPROVE' | 'REJECT';
  quoteNumber: string;
  reason?: string;
}

/** "progress report", the words the nightly message tells people to send. */
const asksForReport = (message: string) =>
  /^progress report[.!?]*$/i.test(message.trim());

/**
 * Reads the two quote commands that need no AI: "approve <quote number>" and
 * "reject <quote number>", the latter optionally followed by a reason
 * ("reject QT-0001: price too low"). Anything more ("approve the Acme quote
 * and send it") is left to the AI router. The number is any word with a
 * digit in it, so an organisation's own numbering works too.
 */
export function parsePlainQuoteCommand(
  message: string,
): PlainQuoteCommand | null {
  const match =
    /^(approve|reject|decline)\s+(?:the\s+)?(?:quote\s+)?(?:no\.?\s*|#\s*)?([A-Za-z0-9][\w/-]*\d[\w/-]*)[.!]?(?:\s*(?:[:,–—-]|\bbecause\b)\s*(.*))?$/i.exec(
      message.trim(),
    );
  if (!match) return null;
  const action = match[1].toLowerCase() === 'approve' ? 'APPROVE' : 'REJECT';
  const reason = match[3]?.trim();
  // Words after an approval may ask for more (sending the invoice), which
  // only the AI router reads, so that is not a plain command.
  if (action === 'APPROVE' && reason) return null;
  return {
    action,
    quoteNumber: match[2],
    ...(reason ? { reason: reason.slice(0, 500) } : {}),
  };
}

/**
 * Lets internal staff drive Kerf by texting the org's Telegram/WhatsApp/Email
 * channel in plain English.
 *
 * Only recognizes senders already linked via a one-time code — see
 * `ChannelsService.processInboundWebhook`, which calls `handleInboundMessage`
 * before falling through to the ordinary customer-contact path.
 *
 * This orchestrates; it does not know what any individual command does. The
 * capabilities live in `SkillRegistry`, so adding one is a new file rather
 * than another branch and two more injected services here.
 */
@Injectable()
export class ChannelCommandService {
  private readonly logger = new Logger(ChannelCommandService.name);

  constructor(
    @InjectRepository(StaffChannelIdentity)
    private readonly identityRepository: Repository<StaffChannelIdentity>,
    @InjectRepository(ChannelLinkCode)
    private readonly linkCodeRepository: Repository<ChannelLinkCode>,
    @InjectRepository(ChannelConversation)
    private readonly conversations: Repository<ChannelConversation>,
    private readonly rbacService: RbacService,
    private readonly registry: SkillRegistry,
    private readonly router: SkillRouterService,
    private readonly audit: AuditService,
    @Optional() private readonly approvalReplies?: ApprovalReplyService,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() private readonly agents?: ChannelAgentService,
    @Optional() private readonly ai?: AiService,
    @Optional() private readonly business?: BusinessService,
    @Optional() private readonly jobFollowUps?: JobFollowUpService,
  ) {}

  // ---- Settings-facing API (linking codes + identity management) ----

  async createLinkCode(
    organizationId: string,
    userId: string,
  ): Promise<{ code: string; expiresAt: Date }> {
    const code = this.generateCode();
    const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS);
    await this.linkCodeRepository.save(
      this.linkCodeRepository.create({
        organizationId,
        userId,
        code,
        expiresAt,
      }),
    );
    return { code, expiresAt };
  }

  async listIdentities(
    organizationId: string,
    userId: string,
  ): Promise<StaffChannelIdentity[]> {
    return this.identityRepository.find({
      where: { organizationId, userId },
      order: { createdAt: 'DESC' },
    });
  }

  async listAllIdentities(
    organizationId: string,
  ): Promise<StaffChannelIdentity[]> {
    return this.identityRepository.find({
      where: { organizationId },
      relations: { user: true },
      order: { createdAt: 'DESC' },
    });
  }

  async revokeIdentity(
    organizationId: string,
    userId: string,
    id: string,
  ): Promise<void> {
    await this.identityRepository.delete({ id, organizationId, userId });
  }

  private generateCode(): string {
    let code = '';
    const bytes = randomBytes(CODE_LENGTH);
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    }
    return code;
  }

  // ---- Inbound message routing ----

  // Keep staff notes and report queries out of the shared inbox, even while
  // the command is still running. Routing independently rechecks identity.
  async privateInput(
    organizationId: string,
    provider: ChannelProviderType,
    identifier: string,
    body: string,
    voice: boolean,
  ): Promise<boolean> {
    if (!this.business?.recognizes(provider, identifier, body, voice))
      return false;
    return this.identityRepository.existsBy({
      organizationId,
      provider,
      identifier,
    });
  }

  async handleInboundMessage(
    organizationId: string,
    provider: ChannelProviderType,
    senderIdentifier: string,
    body: string,
    input?: InboundMedia | { voiceId: string },
    delivery: InboundDelivery = {},
  ): Promise<ChannelCommandResult> {
    const message = (body || '').trim();

    // A group's id is shared by everyone in it, so it is never staff: no
    // link code is consumed from it and no command or approval is taken.
    if (delivery.sharedChat) return { handled: false };
    // A delivery nobody can vouch for may be forged with any sender number,
    // so it must not act as staff either.
    if (delivery.signed === false) {
      return this.refuseUnsigned(
        organizationId,
        provider,
        senderIdentifier,
        message,
        !!input,
      );
    }

    const attachment = input && !('voiceId' in input) ? input : undefined;
    const linked = input
      ? null
      : await this.tryConsumeLinkCode(
          organizationId,
          provider,
          senderIdentifier,
          message,
        );
    if (linked) return linked;

    const identity = await this.identityRepository.findOne({
      where: { organizationId, provider, identifier: senderIdentifier },
    });
    // An unlinked sender learns nothing: fall through to the customer path
    // exactly as before, with no hint that a staff command surface exists.
    if (!identity) return { handled: false };

    const userId = identity.userId;
    const access = await this.rbacService.resolveAccess(userId, organizationId);
    const ctx: SkillContext = {
      organizationId,
      userId,
      provider,
      senderIdentifier,
      permissions: access.permissions,
      message,
      ...(attachment ? { attachment } : {}),
    };

    if (delivery.buttonId && this.jobFollowUps) {
      const answer = await this.jobFollowUps.takeTap(
        organizationId,
        userId,
        provider,
        delivery.buttonId,
      );
      if (answer) return this.reply(ctx, answer);
    }

    await this.expireStale(organizationId, provider, senderIdentifier);

    // A file is always a new command. It cannot be a YES, and answering an
    // open question with a photo means the person has moved on.
    if (attachment) return this.startWithAttachment(ctx);
    const live = await this.findLiveConversation(
      organizationId,
      provider,
      senderIdentifier,
    );

    if (input && 'voiceId' in input) {
      return this.handleVoice(ctx, input.voiceId, live);
    }

    const approval = live ? approvalSlotOf(live) : null;
    if (live && approval && this.approvalReplies) {
      // An approval notice waits a day, so it must not swallow the person's
      // other commands: anything that is not a YES or NO is a new command.
      // "reject <number>" names a quote of its own; read as a reply it would
      // reject the notice's item with the number as the reason.
      if (
        parseApprovalReply(message).kind === 'unclear' ||
        parsePlainQuoteCommand(message)
      ) {
        await this.close(live, 'EXPIRED');
        return this.startFresh(ctx);
      }
      // A reply to an approval notice. A quote's YES falls through to the
      // quote approval skill's own confirmation below.
      const answer = await this.approvalReplies.handle(live, approval, ctx);
      if (answer !== null) return this.reply(ctx, answer);
    }
    if (live?.status === 'AWAITING_CONFIRM') {
      const said = message.toLowerCase();
      if (
        live.slots?.[NOTICE_PROMPT_SLOT] &&
        !AFFIRMATIVE_REPLIES.has(said) &&
        !NEGATIVE_REPLIES.has(said)
      ) {
        await this.close(live, 'EXPIRED');
        return this.startFresh(ctx);
      }
      return this.handleConfirmation(live, ctx);
    }
    if (live?.status === 'COLLECTING') {
      return this.continueCollecting(live, ctx);
    }

    const update = await this.takeJobUpdate(ctx);
    if (update) return update;

    // A bare "yes" with nothing pending is almost always a provider
    // redelivering a confirmation it already delivered, or a person replying
    // to a message that has since expired. Routing it as a fresh command
    // would spend a model call to conclude nothing, and answer with a help
    // message that reads as if the original action never happened.
    const normalized = message.toLowerCase();
    if (
      AFFIRMATIVE_REPLIES.has(normalized) ||
      NEGATIVE_REPLIES.has(normalized)
    ) {
      return this.handleStrayConfirmation(ctx);
    }

    return this.startFresh(ctx);
  }

  private async handleVoice(
    ctx: SkillContext,
    voiceId: string,
    live: ChannelConversation | null,
  ): Promise<ChannelCommandResult> {
    const { organizationId, provider, userId } = ctx;
    // Never turn transcribed speech into a link code or an approval.
    if (live?.status === 'AWAITING_CONFIRM' || (live && approvalSlotOf(live))) {
      return this.reply(
        ctx,
        'Please type YES or NO to answer the pending request before sending another voice note.',
      );
    }
    if (
      !this.ai ||
      !this.moduleRef ||
      (!ctx.permissions.includes(PERMISSIONS.ASSISTANT_USE) &&
        !this.registry
          .permittedFor(ctx.permissions, 'channel')
          .some((skill) => skill.attachment !== 'required'))
    ) {
      return this.reply(ctx, this.helpMessage(ctx));
    }
    try {
      const channels = this.moduleRef.get<ChannelsService>(CHANNEL_SENDER, {
        strict: false,
      });
      const file = await channels.downloadMedia(
        organizationId,
        provider,
        voiceId,
        VOICE_MAX_BYTES,
      );
      ctx.message = await this.ai.transcribeVoice(file.buffer, {
        organizationId,
        userId,
      });
    } catch (error) {
      if (error instanceof AiNotConfiguredException) {
        return this.reply(
          ctx,
          'Voice notes need OpenAI enabled in Settings → AI. You can still type your request.',
        );
      }
      if (error instanceof AiBudgetExceededException) {
        return this.reply(
          ctx,
          'The AI budget has been reached. Your voice note was not processed.',
        );
      }
      return this.reply(
        ctx,
        'I couldn’t read that voice note. Record a new note under 3 minutes or type your request.',
      );
    }
    if (!ctx.message || ctx.message.length > 4000) {
      return this.reply(
        ctx,
        'Please send a shorter, clear voice note or type your request.',
      );
    }
    return live?.status === 'COLLECTING'
      ? this.continueCollecting(live, ctx)
      : ((await this.takeJobUpdate(ctx)) ?? this.startFresh(ctx));
  }

  /**
   * The answer to what the AI asked about one or more jobs, when it is waiting.
   * What it says is recorded at once; a change it implies on the board goes
   * through the work order skill's own preview and YES.
   */
  private async takeJobUpdate(
    ctx: SkillContext,
  ): Promise<ChannelCommandResult | null> {
    // "approve QT-0001" is a command whatever else is waiting.
    if (parsePlainQuoteCommand(ctx.message) || asksForReport(ctx.message)) {
      return null;
    }
    const read = await this.jobFollowUps?.readReply(
      ctx.organizationId,
      ctx.userId,
      ctx.provider,
      ctx.message,
    );
    if (!read) return null;
    if (read.unread) {
      return this.reply(
        ctx,
        `Thanks. I could not read that just now, so I saved your words for the manager with ${read.unread.join(', ')}.`,
      );
    }
    const parts = [
      read.answers
        .map((a) => `Noted for ${a.woNumber}: ${a.summary}`)
        .join('\n'),
    ];
    if (read.waiting.length) {
      parts.push(`Still waiting to hear about ${read.waiting.join(', ')}.`);
    }
    const skill = this.registry
      .permittedFor(ctx.permissions, 'channel')
      .find((s) => s.name === CHANNEL_SKILLS.WORK_ORDER_MANAGE);
    const [change, ...others] = read.answers
      .filter((a) => a.boardAction !== 'NONE')
      .map((a) => ({
        workOrderNumber: a.woNumber,
        action: a.boardAction,
        ...(a.operationLabel && a.boardAction !== 'COMPLETE'
          ? { operationQuery: a.operationLabel }
          : {}),
      }));
    if (skill && change) {
      const next = await this.advance(
        skill,
        others.length ? { ...change, [QUEUE_KEY]: others } : change,
        ctx,
        null,
      );
      if (next.reply?.body) parts.push(next.reply.body);
    }
    return this.reply(ctx, parts.join('\n\n'));
  }

  /** Answers a confirmation that has no live conversation behind it. */
  private async handleStrayConfirmation(
    ctx: SkillContext,
  ): Promise<ChannelCommandResult> {
    const recent = await this.conversations.find({
      where: {
        organizationId: ctx.organizationId,
        provider: ctx.provider,
        senderIdentifier: ctx.senderIdentifier,
      },
      order: { createdAt: 'DESC' },
      take: 1,
    });

    const last = recent[0];
    if (last?.status === 'CONFIRMED') {
      return this.reply(
        ctx,
        'That one is already done — nothing further to do.',
      );
    }
    if (last?.status === 'CANCELLED') {
      return this.reply(ctx, 'That one was already cancelled — nothing to do.');
    }
    return this.reply(
      ctx,
      'Nothing is waiting on a confirmation — it may have expired. Send the command again.',
    );
  }

  /**
   * A staff sender, or a live link code, on a delivery that cannot be
   * verified: nothing is done, and the notice goes to the real number or
   * chat, never back to whoever made the request. Anyone else is a customer.
   */
  private async refuseUnsigned(
    organizationId: string,
    provider: ChannelProviderType,
    senderIdentifier: string,
    message: string,
    hasInput: boolean,
  ): Promise<ChannelCommandResult> {
    const identity = await this.identityRepository.findOne({
      where: { organizationId, provider, identifier: senderIdentifier },
    });
    let userId = identity?.userId;
    if (!userId && !hasInput && message && !message.includes(' ')) {
      const code = await this.linkCodeRepository.findOne({
        where: {
          organizationId,
          code: message.toUpperCase(),
          consumedAt: IsNull(),
        },
      });
      if (code && code.expiresAt.getTime() >= Date.now()) userId = code.userId;
    }
    if (!userId) return { handled: false };
    this.logger.warn(
      `Refused a staff message on an unsigned ${provider} webhook for org ${organizationId}`,
    );
    return { handled: true, userId, reply: { body: UNSIGNED_STAFF_NOTICE } };
  }

  private async tryConsumeLinkCode(
    organizationId: string,
    provider: ChannelProviderType,
    senderIdentifier: string,
    trimmedBody: string,
  ): Promise<ChannelCommandResult | null> {
    if (!trimmedBody || trimmedBody.includes(' ')) return null;

    const candidate = await this.linkCodeRepository.findOne({
      where: {
        organizationId,
        code: trimmedBody.toUpperCase(),
        consumedAt: IsNull(),
      },
    });
    if (!candidate || candidate.expiresAt.getTime() < Date.now()) return null;

    // The read above is only a cheap filter. Consumption is a conditional
    // UPDATE — still unconsumed, still unexpired — committed together with
    // the identity it grants, so two deliveries of the same code cannot both
    // link, and a failure after consuming cannot leave a spent code with no
    // identity behind it.
    const linked = await this.linkCodeRepository.manager.transaction(
      async (em) => {
        const now = new Date();
        const consumed = await em.getRepository(ChannelLinkCode).update(
          {
            id: candidate.id,
            organizationId,
            consumedAt: IsNull(),
            expiresAt: MoreThan(now),
          },
          { consumedAt: now },
        );
        if (!consumed.affected) return false;

        await em
          .createQueryBuilder()
          .insert()
          .into(StaffChannelIdentity)
          .values({
            organizationId,
            provider,
            identifier: senderIdentifier,
            userId: candidate.userId,
          })
          .orIgnore()
          .execute();
        return true;
      },
    );
    if (!linked) return null;

    const alerts = await this.turnOnChatAlerts(
      organizationId,
      candidate.userId,
    );
    return {
      handled: true,
      userId: candidate.userId,
      reply: {
        body: await this.welcome(organizationId, candidate.userId, alerts),
      },
    };
  }

  /** Says only what this person can do: a machine operator approves nothing. */
  private async welcome(
    organizationId: string,
    userId: string,
    alerts: string,
  ): Promise<string> {
    const { permissions } = await this.rbacService.resolveAccess(
      userId,
      organizationId,
    );
    const can = new Set(
      this.registry.permittedFor(permissions, 'channel').map((s) => s.name),
    );
    const decides = can.has(CHANNEL_SKILLS.QUOTE_APPROVE);
    const jobs = can.has(CHANNEL_SKILLS.WORK_ORDER_QUERY);
    const tries = [
      ...(decides ? ['"approve <quote number>"'] : []),
      ...(can.has(CHANNEL_SKILLS.PURCHASE_ORDER_CREATE)
        ? ['"order 500 sheets of 350gsm board from Papertree"']
        : []),
      ...(jobs ? ['"progress report"'] : []),
    ].slice(0, 3);
    return [
      'This channel is now linked to your Kerf account.',
      decides ? alerts.trim() : '',
      jobs
        ? 'Questions about your jobs may come here: tap a button or answer in your own words.'
        : '',
      tries.length ? `Try ${tries.join(' or ')}.` : '',
    ]
      .filter(Boolean)
      .join(' ');
  }

  /**
   * Linking a chat is how people ask for approval requests on their phone,
   * so it turns chat alerts on unless they already chose their own channels.
   * Returns the sentence that tells them, or nothing when it cannot be done.
   */
  private async turnOnChatAlerts(
    organizationId: string,
    userId: string,
  ): Promise<string> {
    let prefs: NotificationPreferencesService | undefined;
    try {
      // The preferences module imports this one, so it is looked up on use.
      prefs = this.moduleRef?.get(NotificationPreferencesService, {
        strict: false,
      });
    } catch {
      prefs = undefined;
    }
    if (!prefs) return '';
    try {
      const result = await prefs.turnOnChatForNewLink(organizationId, userId);
      if (result === 'OWN_CHOICE') {
        return 'Approval alerts still go where you chose in your notification settings; add Chat there to get them here. ';
      }
      return 'Approval requests and their outcomes will now come here too: reply YES or NO to decide. ';
    } catch (err: unknown) {
      this.logger.warn(
        `Could not turn on chat alerts after linking: ${err instanceof Error ? err.message : String(err)}`,
      );
      return '';
    }
  }

  /* ------------------------------------------------------------------ *
   * Conversation states
   * ------------------------------------------------------------------ */

  private async handleConfirmation(
    conversation: ChannelConversation,
    ctx: SkillContext,
  ): Promise<ChannelCommandResult> {
    const normalized = ctx.message.toLowerCase();

    if (NEGATIVE_REPLIES.has(normalized)) {
      await this.close(conversation, 'CANCELLED');
      return this.thenNext(
        conversation,
        ctx,
        'Cancelled — no changes made.',
      );
    }
    if (!AFFIRMATIVE_REPLIES.has(normalized)) {
      return this.reply(
        ctx,
        `Still waiting on your confirmation. Reply YES to go ahead or NO to cancel.`,
      );
    }

    const skill = this.registry.byName(conversation.skillName);
    if (!skill) {
      await this.close(conversation, 'CANCELLED');
      return this.reply(ctx, 'That command is no longer available.');
    }

    // Authority is re-checked here, not reused from when the proposal was
    // made. Permissions sit behind a short cache and a confirmation can
    // arrive fifteen minutes later; a role revoked in between must bite.
    const missing = skill.requiredPermissions.filter(
      (p) => !ctx.permissions.includes(p),
    );
    if (missing.length > 0) {
      await this.close(conversation, 'CANCELLED');
      return this.reply(
        ctx,
        'Your permissions changed — that action is no longer available to you.',
      );
    }

    // Claim the conversation before doing anything. A provider redelivering a
    // webhook it believes failed must not raise a second purchase order: the
    // loser of this conditional update did not claim it, so it reports the
    // work as already done rather than repeating it.
    const claim = await this.conversations
      .createQueryBuilder()
      .update(ChannelConversation)
      .set({
        status: 'CONFIRMED',
        resolvedAt: new Date(),
        idempotencyKey: `confirm:${conversation.id}`,
      })
      .where('id = :id AND status = :status', {
        id: conversation.id,
        status: 'AWAITING_CONFIRM',
      })
      .execute();

    if (!claim.affected) {
      return this.reply(
        ctx,
        'That one is already done — nothing further to do.',
      );
    }

    let outcome: Awaited<ReturnType<ChannelSkill['execute']>>;
    try {
      const resolved = conversation.slots[RESOLVED_KEY];
      outcome = await skill.execute(resolved as never, ctx);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Skill ${conversation.skillName} failed: ${msg}`);
      // The claim marked this CONFIRMED before executing. Left there, a
      // failure would read as "already done" to every later YES and the
      // command could never be retried. Hand the claim back — only if it is
      // still ours — with the error recorded on the row.
      await this.conversations.update(
        { id: conversation.id, status: 'CONFIRMED' },
        {
          status: 'AWAITING_CONFIRM',
          resolvedAt: null,
          idempotencyKey: null,
          // TypeORM's update typing cannot express a free-form jsonb column.
          slots: {
            ...conversation.slots,
            _lastError: msg.slice(0, 500),
          },
        },
      );
      return this.reply(
        ctx,
        `Could not complete that: ${msg}\nReply YES to try again or NO to cancel.`,
      );
    }

    // From here the action has happened. A failure in the bookkeeping below
    // must not hand the claim back — that would let a second YES repeat it.
    try {
      await this.conversations.update(conversation.id, {
        resultType: outcome.resultType ?? null,
        resultId: outcome.resultId ?? null,
      });
      // The record itself was created by an ordinary service call, so the
      // HTTP interceptor never saw it. Without this the trail would show a
      // purchase order that appeared from nowhere; with it, the row names the
      // message, the model and the prompt version that produced it.
      await this.audit.record({
        tenantId: ctx.organizationId,
        actorId: ctx.userId,
        action: `${skill.name.replace('.', '_')}.execute`.slice(0, 80),
        subjectType: outcome.resultType ?? 'CHANNEL_COMMAND',
        subjectId: outcome.resultId ?? null,
        summary: outcome.reply?.slice(0, 200) ?? null,
        after: { slots: conversation.slots[RESOLVED_KEY] ?? null },
        origin: 'AI_DRAFTED',
        channel: channelOriginFor(ctx.provider),
        messageId: conversation.originMessageId,
        model: conversation.originModel,
        // The conversation records the version that routed it; falling back
        // to the skill's own covers a row written before this was stamped.
        promptVersion: conversation.originPromptVersion ?? skill.promptVersion,
        confidence: conversation.confidence,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Skill ${conversation.skillName} succeeded but recording its result failed: ${msg}`,
      );
    }
    return this.thenNext(conversation, ctx, outcome.reply);
  }

  /** The answer to one change, followed by the question about the next. */
  private async thenNext(
    done: ChannelConversation,
    ctx: SkillContext,
    said: string,
  ): Promise<ChannelCommandResult> {
    const queue = done.slots[QUEUE_KEY] as Record<string, unknown>[] | undefined;
    const skill = this.registry
      .permittedFor(ctx.permissions, 'channel')
      .find((s) => s.name === done.skillName);
    if (!queue?.length || !skill) return this.reply(ctx, said);
    const [change, ...others] = queue;
    try {
      const next = await this.advance(
        skill,
        others.length ? { ...change, [QUEUE_KEY]: others } : change,
        ctx,
        null,
      );
      return this.reply(ctx, `${said}\n\n${next.reply?.body ?? ''}`.trim());
    } catch (err: unknown) {
      // The first change is made; say so whatever happens to the next.
      this.logger.warn(
        `Could not go on to the next change: ${err instanceof Error ? err.message : String(err)}`,
      );
      return this.reply(ctx, said);
    }
  }

  private async continueCollecting(
    conversation: ChannelConversation,
    ctx: SkillContext,
  ): Promise<ChannelCommandResult> {
    if (NEGATIVE_REPLIES.has(ctx.message.toLowerCase())) {
      await this.close(conversation, 'CANCELLED');
      return this.thenNext(
        conversation,
        ctx,
        'Cancelled — no changes made.',
      );
    }

    const skill = this.registry.byName(conversation.skillName);
    if (!skill) {
      await this.close(conversation, 'CANCELLED');
      return this.startFresh(ctx);
    }

    const prior = { ...conversation.slots };
    delete prior[RESOLVED_KEY];
    // Underscored slots are a skill's own working state — a document it has
    // already read, say. They are kept, but never put in front of the
    // extractor: they can be large, and they can hold text from a document
    // nobody on the staff wrote.
    const visible = Object.fromEntries(
      Object.entries(prior).filter(([key]) => !key.startsWith('_')),
    );

    // A pending choice is answered in code, so no model call is needed and no
    // model gets the chance to invent an id.
    let merged = prior;
    let model = conversation.originModel;
    if (!prior.pendingChoice) {
      try {
        const extracted = await this.router.extract(
          ctx.message,
          skill,
          visible,
          ctx,
        );
        merged = this.mergeSlots(prior, extracted.slots);
        model = extracted.model;
      } catch (err) {
        if (!(err instanceof AiUnavailableError)) throw err;
        // "Which quote?" answered with a bare number needs no model either.
        const number = /^\S*\d\S*$/.test(ctx.message.trim())
          ? ctx.message.trim().replace(/[.!]$/, '')
          : null;
        if (skill.name !== CHANNEL_SKILLS.QUOTE_APPROVE || !number) {
          return this.reply(ctx, this.degradedMessage(ctx));
        }
        merged = this.mergeSlots(prior, { quoteNumber: number });
      }
    }

    return this.advance(skill, merged, ctx, conversation, model);
  }

  private async startFresh(ctx: SkillContext): Promise<ChannelCommandResult> {
    if (!ctx.message) return this.reply(ctx, this.helpMessage(ctx));
    const report = await this.business?.channel(ctx);
    if (report) return { ...this.reply(ctx, report), privateReply: true };

    // "approve <number>" and "reject <number>" need no model: they go
    // straight to the quote approval skill's own lookup, preview and YES,
    // so they work when the AI is not set up, down or out of budget.
    const plain =
      (await this.startPlainQuoteCommand(ctx)) ??
      (await this.startPlainReport(ctx));
    if (plain) return plain;

    // A skill that needs a file has nothing to do with text alone; offering
    // it would only give the router another way to be wrong. It still shows
    // in the help message, which is how people learn to send the file.
    const candidates = this.registry
      .permittedFor(ctx.permissions, 'channel')
      .filter((skill) => skill.attachment !== 'required');
    if (candidates.length === 0) {
      // Either nothing is permitted, or only file skills are — the help
      // message says which.
      return this.reply(ctx, this.helpMessage(ctx));
    }

    let route;
    let agent: ChannelAgent | null = null;
    try {
      const scoped = await this.scopeToAgent(ctx, candidates);
      agent = scoped.agent;
      route = await this.router.route(
        ctx.message,
        scoped.candidates,
        ctx,
        agent,
      );
    } catch (err) {
      if (!(err instanceof AiUnavailableError)) throw err;
      return this.reply(ctx, this.degradedMessage(ctx));
    }

    if (!route.skill) return this.reply(ctx, this.helpMessage(ctx));

    // A low-confidence route is a suggestion, never a decision. A wrong guess
    // that reaches the confirmation step is a wrong document one "yes" away.
    if (route.confidence < this.router.minConfidence) {
      return this.reply(
        ctx,
        `I'm not sure what you'd like me to do. ${this.helpMessage(ctx)}`,
      );
    }

    const skill = this.registry.byName(route.skill);
    if (!skill) return this.reply(ctx, this.helpMessage(ctx));

    let extracted;
    try {
      extracted = await this.router.extract(ctx.message, skill, {}, ctx, agent);
    } catch (err) {
      if (!(err instanceof AiUnavailableError)) throw err;
      return this.reply(ctx, this.degradedMessage(ctx));
    }

    return this.advance(
      skill,
      extracted.slots,
      ctx,
      null,
      extracted.model,
      route.confidence,
    );
  }

  /**
   * Runs a plain approve/reject command through the quote approval skill,
   * exactly as if the router had picked it, when this person may use it.
   * Null when the message is not one, so the caller routes it as usual.
   */
  private async startPlainQuoteCommand(
    ctx: SkillContext,
  ): Promise<ChannelCommandResult | null> {
    const command = parsePlainQuoteCommand(ctx.message);
    if (!command) return null;
    const skill = this.registry
      .permittedFor(ctx.permissions, 'channel')
      .find((s) => s.name === CHANNEL_SKILLS.QUOTE_APPROVE);
    if (!skill) return null;
    return this.advance(skill, { ...command }, ctx, null, null, 1);
  }

  /** The report is worked out from saved answers, so it needs no model either. */
  private async startPlainReport(
    ctx: SkillContext,
  ): Promise<ChannelCommandResult | null> {
    if (!asksForReport(ctx.message)) return null;
    const skill = this.permitted(ctx, CHANNEL_SKILLS.WORK_ORDER_QUERY);
    if (!skill) return null;
    return this.advance(
      skill,
      { queryType: 'PROGRESS_REPORT' },
      ctx,
      null,
      null,
      1,
    );
  }

  private permitted(ctx: SkillContext, name: string) {
    return this.registry
      .permittedFor(ctx.permissions, 'channel')
      .find((s) => s.name === name);
  }

  /**
   * A message that carries a file goes only to skills that take one. With a
   * single such skill there is nothing to route, so no model call is spent
   * on it; the caption, if any, is still read for slots.
   */
  private async startWithAttachment(
    ctx: SkillContext,
  ): Promise<ChannelCommandResult> {
    const candidates = this.registry
      .permittedFor(ctx.permissions, 'channel')
      .filter((skill) => skill.attachment);
    if (candidates.length === 0) {
      return this.reply(
        ctx,
        "I can't do anything with files here. Send the instruction as text.",
      );
    }

    let skill = candidates[0];
    let confidence: number | undefined;
    if (candidates.length > 1) {
      const resend = `What should I do with this file? Send it again with a note, e.g.\n${candidates
        .map((s) => `• ${s.examples[0]}`)
        .join('\n')}`;
      let route;
      try {
        if (ctx.message) {
          const scoped = await this.scopeToAgent(ctx, candidates);
          route = await this.router.route(
            ctx.message,
            scoped.candidates,
            ctx,
            scoped.agent,
          );
        } else {
          // Nothing typed with it: look at the file to tell what it is.
          const file = await this.fetchAttachment(ctx);
          if (!file) return this.reply(ctx, resend);
          route = await this.router.routeFile(file, candidates, ctx);
        }
      } catch (err) {
        if (!(err instanceof AiUnavailableError)) throw err;
        return this.reply(ctx, this.degradedMessage(ctx));
      }
      const routed = route.skill
        ? this.registry.byName(route.skill)
        : undefined;
      if (!routed || route.confidence < this.router.minConfidence) {
        return this.reply(
          ctx,
          ctx.message ? "I'm not sure what to do with this file." : resend,
        );
      }
      skill = routed;
      confidence = route.confidence;
    }

    let slots: Record<string, unknown> = {};
    let model: string | null = null;
    if (ctx.message) {
      try {
        const extracted = await this.router.extract(
          ctx.message,
          skill,
          {},
          ctx,
        );
        slots = extracted.slots;
        model = extracted.model;
      } catch (err) {
        if (!(err instanceof AiUnavailableError)) throw err;
        return this.reply(ctx, this.degradedMessage(ctx));
      }
    }
    return this.advance(skill, slots, ctx, null, model, confidence);
  }

  /**
   * Narrows a command to the staff agent it belongs to.
   *
   * When the organization has staff agents on this channel, the one whose
   * description fits takes the command and only its tools are offered — still
   * limited to what this person may do. With no agents, or none that fits,
   * every permitted skill is offered, as before agents existed.
   */
  private async scopeToAgent(
    ctx: SkillContext,
    candidates: ChannelSkill<never>[],
  ): Promise<{
    candidates: ChannelSkill<never>[];
    agent: ChannelAgent | null;
  }> {
    const all = { candidates, agent: null };
    if (!this.agents || !this.ai) return all;
    const agents = (
      await this.agents.findEnabled(ctx.organizationId, 'STAFF', ctx.provider)
    ).filter((agent) =>
      candidates.some((skill) => agent.skills.includes(skill.name)),
    );
    if (agents.length === 0) return all;

    let agent: ChannelAgent | null;
    try {
      agent = await new ChannelAgentRunner({
        aiService: this.ai,
        agents: this.agents,
      }).route(ctx.organizationId, ctx.message, agents);
    } catch (err) {
      this.logger.warn(
        `Agent routing failed, degrading: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new AiUnavailableError();
    }
    if (!agent) return all;
    const mine = agent;
    return {
      candidates: candidates.filter((skill) =>
        mine.skills.includes(skill.name),
      ),
      agent,
    };
  }

  /** The attached file's bytes, or null when they cannot be had; never throws. */
  private async fetchAttachment(
    ctx: SkillContext,
  ): Promise<{ buffer: Buffer; mimeType: string; filename?: string } | null> {
    if (!ctx.attachment || !this.moduleRef) return null;
    try {
      // ChannelsService depends on this service, so it is looked up on use.
      const channels = this.moduleRef.get<ChannelsService>(CHANNEL_SENDER, {
        strict: false,
      });
      const file = await channels.downloadMedia(
        ctx.organizationId,
        ctx.provider,
        ctx.attachment.id,
        BILL_CAPTURE_MAX_BYTES,
      );
      return {
        buffer: file.buffer,
        mimeType: ctx.attachment.mimeType,
        filename: ctx.attachment.filename,
      };
    } catch (err) {
      this.logger.warn(
        `Could not fetch a file to route it: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /** Resolve, then either ask, refuse, or propose. The single place that writes conversation state. */
  private async advance(
    skill: ChannelSkill<never>,
    slots: Record<string, unknown>,
    ctx: SkillContext,
    existing: ChannelConversation | null,
    model?: string | null,
    confidence?: number,
  ): Promise<ChannelCommandResult> {
    const resolution = await skill.resolve(slots, ctx);

    if (resolution.kind === 'refused') {
      if (existing) await this.close(existing, 'CANCELLED');
      return this.reply(ctx, resolution.reason);
    }

    if (resolution.kind === 'question') {
      await this.persist(ctx, skill.name, resolution.slots, 'COLLECTING', {
        pendingQuestion: resolution.question,
        existing,
        model,
        confidence,
        promptVersion: skill.promptVersion,
      });
      return this.reply(ctx, resolution.question);
    }

    // Looking something up changes nothing, so there is nothing to confirm.
    if (skill.isMutating === false) {
      if (existing) await this.close(existing, 'CONFIRMED');
      const { reply } = await skill.execute(resolution.value, ctx);
      return this.reply(ctx, reply);
    }

    const preview = await skill.preview(resolution.value, ctx);
    await this.persist(
      ctx,
      skill.name,
      { ...slots, [RESOLVED_KEY]: resolution.value },
      'AWAITING_CONFIRM',
      {
        pendingQuestion: null,
        existing,
        model,
        confidence,
        promptVersion: skill.promptVersion,
      },
    );
    return this.reply(ctx, preview);
  }

  /* ------------------------------------------------------------------ *
   * Conversation persistence
   * ------------------------------------------------------------------ */

  private async findLiveConversation(
    organizationId: string,
    provider: ChannelProviderType,
    senderIdentifier: string,
  ): Promise<ChannelConversation | null> {
    const rows = await this.conversations.find({
      where: [
        { organizationId, provider, senderIdentifier, status: 'COLLECTING' },
        {
          organizationId,
          provider,
          senderIdentifier,
          status: 'AWAITING_CONFIRM',
        },
      ],
      order: { createdAt: 'DESC' },
      take: 1,
    });
    const row = rows[0];
    if (!row) return null;
    return row.expiresAt.getTime() > Date.now() ? row : null;
  }

  private async expireStale(
    organizationId: string,
    provider: ChannelProviderType,
    senderIdentifier: string,
  ): Promise<void> {
    await this.conversations.update(
      {
        organizationId,
        provider,
        senderIdentifier,
        status: Not(In(['CONFIRMED', 'CANCELLED', 'EXPIRED'])),
        expiresAt: LessThan(new Date()),
      },
      { status: 'EXPIRED', resolvedAt: new Date() },
    );
  }

  private async persist(
    ctx: SkillContext,
    skillName: ChannelSkillName,
    slots: Record<string, unknown>,
    status: 'COLLECTING' | 'AWAITING_CONFIRM',
    extra: {
      pendingQuestion: string | null;
      existing: ChannelConversation | null;
      model?: string | null;
      confidence?: number;
      promptVersion: string;
    },
  ): Promise<void> {
    const expiresAt = new Date(Date.now() + CHANNEL_CONVERSATION_TTL_MS);

    if (extra.existing) {
      // `save` rather than `update`: TypeORM's update typing cannot express a
      // free-form jsonb column, and the row is already loaded here anyway.
      await this.conversations.save({
        ...extra.existing,
        slots,
        status,
        pendingQuestion: extra.pendingQuestion,
        expiresAt,
        originModel: extra.model ?? extra.existing.originModel,
      });
      return;
    }

    // One live command per sender: a new one supersedes whatever was open
    // rather than racing it.
    await this.conversations.update(
      {
        organizationId: ctx.organizationId,
        provider: ctx.provider,
        senderIdentifier: ctx.senderIdentifier,
        status: Not(In(['CONFIRMED', 'CANCELLED', 'EXPIRED'])),
      },
      { status: 'EXPIRED', resolvedAt: new Date() },
    );

    await this.conversations.save(
      this.conversations.create({
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        provider: ctx.provider,
        senderIdentifier: ctx.senderIdentifier,
        skillName,
        slots,
        status,
        pendingQuestion: extra.pendingQuestion,
        originModel: extra.model ?? null,
        originPromptVersion: extra.promptVersion,
        confidence: extra.confidence ?? null,
        expiresAt,
      }),
    );
  }

  private async close(
    conversation: ChannelConversation,
    status: 'CONFIRMED' | 'CANCELLED' | 'EXPIRED',
  ): Promise<void> {
    await this.conversations.update(conversation.id, {
      status,
      resolvedAt: new Date(),
    });
  }

  /* ------------------------------------------------------------------ *
   * Replies
   * ------------------------------------------------------------------ */

  private reply(ctx: SkillContext, body: string): ChannelCommandResult {
    return { handled: true, userId: ctx.userId, reply: { body } };
  }

  private mergeSlots(
    prior: Record<string, unknown>,
    incoming: Record<string, unknown>,
  ): Record<string, unknown> {
    const merged = { ...prior };
    for (const [key, value] of Object.entries(incoming)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value) && value.length === 0) continue;
      merged[key] = value;
    }
    return merged;
  }

  /** Lists only what still works with the AI unavailable, for this person. */
  private degradedMessage(ctx: SkillContext): string {
    const lines = [
      'The AI isn’t available right now, so I can only take these exact commands:',
      ...(this.permitted(ctx, CHANNEL_SKILLS.QUOTE_APPROVE)
        ? ['• approve <quote number>', '• reject <quote number>: reason']
        : []),
      ...(this.permitted(ctx, CHANNEL_SKILLS.WORK_ORDER_QUERY)
        ? ['• progress report']
        : []),
      '• YES or NO in reply to an approval request',
    ];
    return lines.join('\n');
  }

  /** Only ever lists capabilities this user actually holds. */
  private helpMessage(ctx: SkillContext): string {
    const permitted = this.registry.permittedFor(ctx.permissions, 'channel');
    if (permitted.length === 0)
      return "You don't have permission to run any commands here.";
    return `I can help with:\n${permitted
      .map((s) => `• ${s.examples[0]}`)
      .join('\n')}`;
  }
}

/** Where the instruction arrived from, in the audit trail's vocabulary. */
function channelOriginFor(
  provider: ChannelProviderType,
): 'TELEGRAM' | 'WHATSAPP' | 'EMAIL' | 'SYSTEM' {
  if (provider === ChannelProviderType.TELEGRAM) return 'TELEGRAM';
  if (provider === ChannelProviderType.WHATSAPP_META) return 'WHATSAPP';
  if (
    provider === ChannelProviderType.EMAIL_SMTP ||
    provider === ChannelProviderType.EMAIL_RESEND
  )
    return 'EMAIL';
  return 'SYSTEM';
}
