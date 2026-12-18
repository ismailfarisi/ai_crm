import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThanOrEqual, Not, Repository } from 'typeorm';
import {
  PERMISSIONS,
  resolveQuotingPlaybook,
  trackEnquiries,
  type EnquiryReport,
  type TrackedThread,
} from '@saas/shared';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { CostingPolicy } from '../catalog/entities/costing-policy.entity';
import { EmailAccount } from './entities/email-account.entity';
import { EmailMessage } from './entities/email-message.entity';
import { EmailFolder, EmailThread } from './entities/email-thread.entity';

/** How far back to look when nothing narrower is asked for. */
const DEFAULT_LOOKBACK_DAYS = 30;
/** A cap on threads read per report, so one large inbox cannot stall the API. */
const MAX_THREADS = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface EnquiryQuery {
  days?: number;
}

/**
 * Which requests for quotation have had no reply, and which customers have
 * chased. Reads only mail already synced into the CRM, from the accounts the
 * person may read; it never connects to a mailbox itself.
 */
@Injectable()
export class EnquiryTrackerService {
  constructor(
    @InjectRepository(EmailAccount)
    private readonly accounts: Repository<EmailAccount>,
    @InjectRepository(EmailThread)
    private readonly threads: Repository<EmailThread>,
    @InjectRepository(EmailMessage)
    private readonly messages: Repository<EmailMessage>,
    @InjectRepository(CostingPolicy)
    private readonly policies: Repository<CostingPolicy>,
  ) {}

  async report(
    actor: AuthenticatedUser,
    query: EnquiryQuery = {},
    now: Date = new Date(),
  ): Promise<EnquiryReport> {
    const tenantId = actor.organizationId;
    const accounts = await this.visibleAccounts(actor);
    const policy = await this.policies.findOne({ where: { tenantId } });
    const playbook = resolveQuotingPlaybook(policy?.quotingPlaybook ?? null);
    // The connected mailboxes are the shop's own, whatever the playbook says.
    const ownAddresses = [
      ...new Set([
        ...playbook.enquiries.ownAddresses,
        ...accounts.map((a) => a.emailAddress.toLowerCase()),
      ]),
    ];
    const slaDays = playbook.enquiries.slaDays;
    if (!accounts.length || !ownAddresses.length) {
      return trackEnquiries([], ['-'], now, slaDays);
    }

    const days = Math.min(
      Math.max(query.days ?? DEFAULT_LOOKBACK_DAYS, 1),
      365,
    );
    const threads = await this.threads.find({
      where: {
        tenantId,
        emailAccountId: In(accounts.map((a) => a.id)),
        lastMessageAt: MoreThanOrEqual(new Date(now.getTime() - days * DAY_MS)),
        folder: Not(
          In([EmailFolder.SPAM, EmailFolder.TRASH, EmailFolder.DRAFTS]),
        ),
      },
      order: { lastMessageAt: 'DESC' },
      take: MAX_THREADS,
    });
    if (!threads.length) return trackEnquiries([], ownAddresses, now, slaDays);

    const messages = await this.messages.find({
      where: { tenantId, threadId: In(threads.map((t) => t.id)) },
      select: {
        id: true,
        threadId: true,
        fromEmail: true,
        toEmails: true,
        ccEmails: true,
        subject: true,
        bodyText: true,
        sentAt: true,
      },
      order: { sentAt: 'ASC' },
    });
    const byThread = new Map<string, EmailMessage[]>();
    for (const message of messages) {
      const list = byThread.get(message.threadId) ?? [];
      list.push(message);
      byThread.set(message.threadId, list);
    }

    const tracked: TrackedThread[] = threads.map((thread) => ({
      id: thread.id,
      subject: thread.subject || null,
      messages: (byThread.get(thread.id) ?? []).map((m) => ({
        fromEmail: m.fromEmail,
        toEmails: (m.toEmails ?? []).map((r) => r.email),
        ccEmails: (m.ccEmails ?? []).map((r) => r.email),
        sentAt: m.sentAt,
        subject: m.subject,
        // Enough to tell a request for prices from other mail.
        bodyText: (m.bodyText ?? '').slice(0, 2000),
      })),
    }));
    return trackEnquiries(tracked, ownAddresses, now, slaDays);
  }

  /** The same rule as the inbox: own and shared accounts, or all with rights. */
  private visibleAccounts(actor: AuthenticatedUser): Promise<EmailAccount[]> {
    const seeAll =
      actor.isOwner ||
      actor.permissions.includes(PERMISSIONS.EMAIL_READ_ALL) ||
      actor.permissions.includes(PERMISSIONS.EMAIL_MANAGE);
    const qb = this.accounts
      .createQueryBuilder('account')
      .select(['account.id', 'account.emailAddress'])
      .where('account.tenantId = :tenantId', {
        tenantId: actor.organizationId,
      });
    if (!seeAll) {
      qb.andWhere('(account.userId = :uid OR account.isShared = true)', {
        uid: actor.id,
      });
    }
    return qb.getMany();
  }
}
