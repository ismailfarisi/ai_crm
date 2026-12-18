import type { Repository } from 'typeorm';
import { PERMISSIONS } from '@saas/shared';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { EnquiryTrackerService } from './enquiry-tracker.service';
import type { EmailAccount } from './entities/email-account.entity';
import type { EmailMessage } from './entities/email-message.entity';
import type { EmailThread } from './entities/email-thread.entity';
import type { CostingPolicy } from '../catalog/entities/costing-policy.entity';

const now = new Date('2026-12-18T10:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

const message = (
  threadId: string,
  fromEmail: string,
  to: string,
  sentAt: Date,
  bodyText = 'Please quote 1000 boxes',
) =>
  ({
    id: `${threadId}-${sentAt.getTime()}`,
    threadId,
    fromEmail,
    toEmails: [{ email: to }],
    ccEmails: [],
    subject: 'RFQ: gift boxes',
    bodyText,
    sentAt,
  }) as unknown as EmailMessage;

describe('EnquiryTrackerService', () => {
  let accountQuery: {
    select: jest.Mock;
    where: jest.Mock;
    andWhere: jest.Mock;
    getMany: jest.Mock;
  };
  let threads: { find: jest.Mock };
  let messages: { find: jest.Mock };
  let policies: { findOne: jest.Mock };
  let service: EnquiryTrackerService;
  const user = {
    id: 'u1',
    organizationId: 't1',
    isOwner: false,
    permissions: [PERMISSIONS.EMAIL_READ],
  } as unknown as AuthenticatedUser;

  beforeEach(() => {
    accountQuery = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'acc-1', emailAddress: 'Sales@Shop.example' },
        ]),
    };
    threads = {
      find: jest.fn().mockResolvedValue([
        { id: 'th-1', subject: 'RFQ: gift boxes' },
        { id: 'th-2', subject: 'RFQ: tubes' },
      ]),
    };
    messages = {
      find: jest
        .fn()
        .mockResolvedValue([
          message(
            'th-1',
            'buyer@client.example',
            'sales@shop.example',
            daysAgo(5),
          ),
          message(
            'th-1',
            'buyer@client.example',
            'sales@shop.example',
            daysAgo(4),
            'Any update on the quote?',
          ),
          message(
            'th-2',
            'tubes@other.example',
            'sales@shop.example',
            daysAgo(3),
          ),
          message(
            'th-2',
            'sales@shop.example',
            'tubes@other.example',
            daysAgo(1),
            'Prices attached.',
          ),
        ]),
    };
    policies = {
      findOne: jest.fn().mockResolvedValue({
        quotingPlaybook: {
          enquiries: { ownAddresses: ['shop.example'], slaDays: 2 },
        },
      }),
    };
    service = new EnquiryTrackerService(
      {
        createQueryBuilder: jest.fn(() => accountQuery),
      } as unknown as Repository<EmailAccount>,
      threads as unknown as Repository<EmailThread>,
      messages as unknown as Repository<EmailMessage>,
      policies as unknown as Repository<CostingPolicy>,
    );
  });

  it('lists unanswered requests and chasers from synced mail only', async () => {
    const report = await service.report(user, {}, now);
    expect(report.counts.rfqs).toBe(2);
    expect(report.needsReply.map((e) => e.threadId)).toEqual(['th-1']);
    expect(report.needsReply[0]).toMatchObject({
      status: 'overdue',
      unansweredFollowUps: 1,
      customerEmail: 'buyer@client.example',
    });
    expect(report.answered.map((e) => e.threadId)).toEqual(['th-2']);
  });

  it('reads only the accounts this person may see', async () => {
    await service.report(user, {}, now);
    expect(accountQuery.andWhere).toHaveBeenCalledWith(
      '(account.userId = :uid OR account.isShared = true)',
      { uid: 'u1' },
    );
    expect(threads.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: 't1' }),
      }),
    );
  });

  it('counts the connected mailbox as its own even with no playbook', async () => {
    policies.findOne.mockResolvedValue(null);
    const report = await service.report(user, {}, now);
    expect(report.answered.map((e) => e.threadId)).toEqual(['th-2']);
  });

  it('returns an empty report when no mailbox is connected', async () => {
    accountQuery.getMany.mockResolvedValue([]);
    const report = await service.report(user, {}, now);
    expect(report.counts.rfqs).toBe(0);
    expect(threads.find).not.toHaveBeenCalled();
  });
});
