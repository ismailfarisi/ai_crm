import { ChannelProviderType } from '../channels/entities/channel-config.entity';
import { StaffNoticeService } from './staff-notice.service';
import { approvalRecipients } from './approval-recipients';
import { effectivePreferences, quietUntil } from './approval-notice.logic';

jest.mock('./approval-recipients', () => ({
  ...jest.requireActual<object>('./approval-recipients'),
  approvalRecipients: jest.fn(),
}));
jest.mock('./approval-notice.logic', () => ({
  effectivePreferences: jest.fn(),
  quietUntil: jest.fn(),
}));

const TENANT = 'org-1';
const notice = {
  type: 'CHASER_READY' as const,
  title: 'Follow-up 1 of 3 for invoice INV-1',
  body: 'To: ap@client.ae',
  link: '/invoices/inv-1',
  entityType: 'INVOICE',
  entityId: 'inv-1',
};
const prompt = {
  skillName: 'chaser.send',
  resolved: { chaserId: 'c1' },
  ask: 'Reply YES to send it to ap@client.ae, or NO to leave it.',
};

function setup(options: { live?: boolean; identities?: number } = {}) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const queryBuilder = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([]),
  };
  const dataSource = {
    manager: { createQueryBuilder: jest.fn(() => queryBuilder) },
    query: jest.fn(async (sql: string, params: unknown[]) => {
      queries.push({ sql, params });
      if (sql.includes('FROM "staff_channel_identities"')) {
        return Array.from({ length: options.identities ?? 1 }, () => ({
          provider: ChannelProviderType.WHATSAPP_META,
          identifier: '+971500000000',
        }));
      }
      if (sql.includes('SELECT "id" FROM "channel_conversations"')) {
        return options.live ? [{ id: 'busy' }] : [];
      }
      return [];
    }),
  };
  const channels = { sendMessage: jest.fn().mockResolvedValue(undefined) };
  const config = { get: jest.fn().mockReturnValue('https://app.example.com') };
  const service = new StaffNoticeService(
    dataSource as never,
    channels as never,
    config as never,
  );
  return { service, dataSource, channels, queries };
}

describe('StaffNoticeService', () => {
  beforeEach(() => {
    jest.mocked(approvalRecipients).mockResolvedValue(['u1', 'u2']);
    jest
      .mocked(effectivePreferences)
      .mockReturnValue({ approvalChannels: ['IN_APP', 'CHAT'] } as never);
    jest.mocked(quietUntil).mockReturnValue(null);
  });

  it('writes a bell item for everyone who can act, and a chat message with the YES prompt', async () => {
    const t = setup();
    const result = await t.service.notify(
      TENANT,
      ['invoice:manage'],
      notice,
      prompt,
    );

    expect(result).toEqual({ bell: 2, chat: 2 });
    const bells = t.queries.filter((q) =>
      q.sql.includes('INSERT INTO "notifications"'),
    );
    expect(bells.map((b) => b.params[1])).toEqual(['u1', 'u2']);
    const opened = t.queries.filter((q) =>
      q.sql.includes('INSERT INTO "channel_conversations"'),
    );
    expect(opened).toHaveLength(2);
    expect(opened[0].params[4]).toBe('chaser.send');
    expect(JSON.parse(opened[0].params[5] as string)).toEqual({
      _resolved: { chaserId: 'c1' },
      _notice: true,
    });
    const body = t.channels.sendMessage.mock.calls[0][2].body as string;
    expect(body).toContain(notice.title);
    expect(body).toContain(prompt.ask);
    expect(body).toContain('https://app.example.com/invoices/inv-1');
  });

  it('does not ask YES of someone in the middle of another command', async () => {
    const t = setup({ live: true });
    await t.service.notify(TENANT, [], notice, prompt);
    expect(
      t.queries.some((q) =>
        q.sql.includes('INSERT INTO "channel_conversations"'),
      ),
    ).toBe(false);
    expect(t.channels.sendMessage.mock.calls[0][2].body).not.toContain(
      'Reply YES',
    );
  });

  it('keeps to the bell for people who chose no chat, or are in quiet hours', async () => {
    jest
      .mocked(effectivePreferences)
      .mockReturnValue({ approvalChannels: ['IN_APP'] } as never);
    const off = setup();
    await expect(
      off.service.notify(TENANT, [], notice, prompt),
    ).resolves.toEqual({ bell: 2, chat: 0 });

    jest
      .mocked(effectivePreferences)
      .mockReturnValue({ approvalChannels: ['CHAT'] } as never);
    jest.mocked(quietUntil).mockReturnValue(new Date());
    const quiet = setup();
    await expect(
      quiet.service.notify(TENANT, [], notice, prompt),
    ).resolves.toEqual({ bell: 2, chat: 0 });
    expect(quiet.channels.sendMessage).not.toHaveBeenCalled();
  });

  it('never fails the work that called it', async () => {
    jest.mocked(approvalRecipients).mockRejectedValue(new Error('db down'));
    const t = setup();
    await expect(t.service.notify(TENANT, [], notice)).resolves.toEqual({
      bell: 0,
      chat: 0,
    });

    jest.mocked(approvalRecipients).mockResolvedValue(['u1']);
    const failing = setup();
    failing.channels.sendMessage.mockRejectedValue(new Error('whatsapp down'));
    await expect(failing.service.notify(TENANT, [], notice)).resolves.toEqual({
      bell: 1,
      chat: 0,
    });
  });
});
