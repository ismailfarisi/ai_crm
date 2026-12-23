import { ApprovalNoticeDispatcherService } from './approval-notice-dispatcher.service';
import type { ApprovalRequest } from './entities/approval-request.entity';

/**
 * A small in-memory stand-in for the tables the dispatcher touches: enough
 * to show that a redelivered outbox message sends nothing twice and that a
 * decided item gets no reminder.
 */
function harness(opts: {
  request: Partial<ApprovalRequest>;
  holders?: string[];
  itemPending?: boolean;
  deferred?: Array<Record<string, unknown>>;
  /** Users who hold quote:view_cost. */
  costViewers?: string[];
  /** The quote's lines, for its margin. */
  quoteItems?: unknown[];
}) {
  const request = {
    id: 'req-1',
    tenantId: 't1',
    itemType: 'QUOTE',
    itemId: 'q1',
    requestedByUserId: 'requester',
    permissions: ['quote:approve'],
    recipientUserId: null,
    title: 'QT-1 for Acme',
    body: '100.00 AED',
    link: '/quotes/q1',
    meta: null,
    notifyNow: true,
    status: 'PENDING',
    decidedByUserId: null,
    comment: null,
    ...opts.request,
  } as ApprovalRequest;
  const claimed = new Set<string>();
  const bell: string[] = [];
  const bellBodies: Record<string, string> = {};
  const mail = { sendMail: jest.fn().mockResolvedValue(undefined) };
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('WHERE "status" = \'DEFERRED\''))
      return opts.deferred ?? [];
    if (sql.includes('INSERT INTO "approval_deliveries"')) {
      const key = params.slice(1, 5).join('|');
      if (claimed.has(key)) return [];
      claimed.add(key);
      return [{ id: key }];
    }
    if (sql.includes('AND u."id" = $3')) {
      return (opts.costViewers ?? []).includes(params[2] as string)
        ? [{ id: params[2] }]
        : [];
    }
    if (sql.includes('SELECT "items" FROM "quotes"')) {
      return [{ items: opts.quoteItems ?? [] }];
    }
    if (sql.includes('FROM "users" u')) {
      return (opts.holders ?? []).map((id) => ({ id }));
    }
    if (sql.includes('SELECT 1 FROM "users"')) return [{}];
    if (sql.includes('SELECT "email" FROM "users"'))
      return [{ email: `${String(params[0])}@x.test` }];
    if (sql.includes('INSERT INTO "notifications"')) {
      bell.push(params[1] as string);
      bellBodies[params[1] as string] = params[4] as string;
      return [];
    }
    if (/"quotes"|assistant_turns|automation_approvals/.test(sql))
      return opts.itemPending === false ? [] : [{}];
    if (sql.includes('staff_channel_identities')) return [];
    return [];
  });
  const manager = {
    query,
    findOne: jest.fn(async () => ({ ...request })),
    update: jest.fn(async () => ({})),
    createQueryBuilder: () => ({
      where() {
        return this;
      },
      andWhere() {
        return this;
      },
      getMany: async () => [],
    }),
  };
  const dataSource = { manager, query } as never;
  const notifications = { resolve: jest.fn().mockResolvedValue(undefined) };
  const service = new ApprovalNoticeDispatcherService(
    dataSource,
    { registerHandler: jest.fn() } as never,
    {
      runAsSystem: (fn: () => unknown) => fn(),
      runWithTenant: (_t: string, fn: () => unknown) => fn(),
    } as never,
    mail as never,
    notifications as never,
    { sendMessage: jest.fn() } as never,
    { get: () => 'https://app.kerf.test' } as never,
  );
  const message = (eventType: string) =>
    ({
      id: 'm1',
      tenantId: 't1',
      kind: 'approval_notice',
      eventType,
      payload: { requestId: 'req-1' },
    }) as never;
  return { service, mail, bell, bellBodies, manager, notifications, message };
}

describe('ApprovalNoticeDispatcherService', () => {
  const costedLine = {
    id: 'l1',
    description: 'Rigid boxes',
    quantity: 100,
    unitPrice: 1,
    discount: 0,
    taxRate: 0,
    subtotal: 100,
    cost: { totalCost: 75 },
  };

  it('shows the margin only to an approver who may see cost', async () => {
    const h = harness({
      request: {},
      holders: ['a1', 'a2'],
      costViewers: ['a1'],
      quoteItems: [costedLine],
    });
    await h.service.handle(h.message('approval.requested'));
    expect(h.bellBodies.a1).toBe('100.00 AED · margin 25.0%');
    expect(h.bellBodies.a2).toBe('100.00 AED');
  });

  it('leaves the margin out when a line has no cost', async () => {
    const h = harness({
      request: {},
      holders: ['a1'],
      costViewers: ['a1'],
      quoteItems: [costedLine, { ...costedLine, id: 'l2', cost: undefined }],
    });
    await h.service.handle(h.message('approval.requested'));
    expect(h.bellBodies.a1).toBe('100.00 AED');
  });

  it('tells every approver by bell and email, never the requester', async () => {
    const h = harness({ request: {}, holders: ['requester', 'a1', 'a2'] });
    await h.service.handle(h.message('approval.requested'));
    expect(h.bell.sort()).toEqual(['a1', 'a2']);
    expect(h.mail.sendMail.mock.calls.map((c) => c[0].to).sort()).toEqual([
      'a1@x.test',
      'a2@x.test',
    ]);
    expect(h.mail.sendMail.mock.calls[0][0].text).toContain(
      'https://app.kerf.test/quotes/q1',
    );
  });

  it('sends nothing twice when the outbox redelivers the same notice', async () => {
    const h = harness({ request: {}, holders: ['a1'] });
    await h.service.handle(h.message('approval.requested'));
    await h.service.handle(h.message('approval.requested'));
    expect(h.bell).toEqual(['a1']);
    expect(h.mail.sendMail).toHaveBeenCalledTimes(1);
  });

  it('sends the reminder as a separate event, once', async () => {
    const h = harness({ request: {}, holders: ['a1'] });
    await h.service.handle(h.message('approval.requested'));
    await h.service.handle(h.message('approval.reminder'));
    await h.service.handle(h.message('approval.reminder'));
    expect(h.mail.sendMail).toHaveBeenCalledTimes(2);
    expect(h.mail.sendMail.mock.calls[1][0].subject).toMatch(/^Still waiting/);
  });

  it('drops a reminder once a decision has been recorded', async () => {
    const h = harness({ request: { status: 'APPROVED' }, holders: ['a1'] });
    await h.service.handle(h.message('approval.reminder'));
    expect(h.mail.sendMail).not.toHaveBeenCalled();
    expect(h.bell).toEqual([]);
  });

  it('drops a reminder, and stops reminding, when the item was decided another way', async () => {
    const h = harness({ request: {}, holders: ['a1'], itemPending: false });
    await h.service.handle(h.message('approval.reminder'));
    expect(h.mail.sendMail).not.toHaveBeenCalled();
    expect(h.manager.update).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'req-1', status: 'PENDING' }),
      expect.objectContaining({ status: 'CLOSED' }),
    );
  });

  it('tells the requester the outcome and clears the approvers’ bell items', async () => {
    const h = harness({
      request: {
        status: 'REJECTED',
        decidedByUserId: 'a1',
        comment: 'Too cheap',
      },
      holders: ['a1'],
    });
    await h.service.handle(h.message('approval.decided'));
    expect(h.notifications.resolve).toHaveBeenCalledWith('t1', 'q1');
    expect(h.bell).toEqual(['requester']);
    expect(h.mail.sendMail.mock.calls[0][0].subject).toBe(
      'Quote rejected: QT-1 for Acme',
    );
  });

  it('does not tell someone about their own decision', async () => {
    const h = harness({
      request: { status: 'APPROVED', decidedByUserId: 'requester' },
    });
    await h.service.handle(h.message('approval.decided'));
    expect(h.mail.sendMail).not.toHaveBeenCalled();
  });

  it('only asks the named person, with no immediate notice, for a deferred request', async () => {
    const h = harness({
      request: {
        itemType: 'ASSISTANT_ACTION',
        recipientUserId: 'owner',
        notifyNow: false,
        permissions: [],
      },
    });
    await h.service.handle(h.message('approval.requested'));
    expect(h.bell).toEqual([]);
    await h.service.handle(h.message('approval.reminder'));
    expect(h.bell).toEqual(['owner']);
  });

  it('puts a deferred notice that fails back in the queue', async () => {
    const row = {
      id: 'd1',
      tenant_id: 't1',
      request_id: 'req-1',
      user_id: 'a1',
      event: 'REQUESTED',
      channel: 'EMAIL',
      attempts: 1,
    };
    const h = harness({ request: {}, deferred: [row] });
    h.mail.sendMail.mockRejectedValueOnce(new Error('SES down'));
    await h.service.sendDeferred();
    expect(h.manager.update).toHaveBeenLastCalledWith(
      expect.anything(),
      'd1',
      expect.objectContaining({ status: 'DEFERRED' }),
    );

    const last = harness({ request: {}, deferred: [{ ...row, attempts: 5 }] });
    last.mail.sendMail.mockRejectedValueOnce(new Error('SES down'));
    await last.service.sendDeferred();
    expect(last.manager.update).toHaveBeenLastCalledWith(
      expect.anything(),
      'd1',
      expect.objectContaining({ status: 'FAILED' }),
    );
  });

  it('retries only the channel that failed', async () => {
    const h = harness({ request: {}, holders: ['a1'] });
    h.mail.sendMail.mockRejectedValueOnce(new Error('SES down'));
    await expect(
      h.service.handle(h.message('approval.requested')),
    ).rejects.toThrow('EMAIL: SES down');
    expect(h.bell).toEqual(['a1']);
  });
});
