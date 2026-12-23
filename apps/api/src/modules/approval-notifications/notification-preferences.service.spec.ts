import { NotificationPreferencesService } from './notification-preferences.service';

describe('NotificationPreferencesService.turnOnChatForNewLink', () => {
  const tenantId = 'org-1';
  const userId = 'user-1';

  function make(rows: any[]) {
    const prefs = {
      findOne: jest.fn(
        async ({ where }: any) =>
          rows.find(
            (r) =>
              r.tenantId === where.tenantId &&
              (typeof where.userId === 'string'
                ? r.userId === where.userId
                : r.userId === null),
          ) ?? null,
      ),
      create: jest.fn((row: any) => row),
      save: jest.fn(async (row: any) => {
        rows.push(row);
        return row;
      }),
    };
    return {
      prefs,
      service: new NotificationPreferencesService(prefs as any, {} as any),
    };
  }

  it('adds chat to the organisation default for someone who never chose', async () => {
    const { service, prefs } = make([]);
    await expect(service.turnOnChatForNewLink(tenantId, userId)).resolves.toBe(
      'ENABLED',
    );
    const saved = prefs.save.mock.calls[0][0];
    expect(saved).toMatchObject({ tenantId, userId });
    expect(saved.approvalChannels).toContain('CHAT');
    expect(saved.approvalChannels).toContain('BELL');
    expect(saved.outcomeChannels).toContain('CHAT');
  });

  it('keeps the other channels the organisation default has', async () => {
    const { service, prefs } = make([
      {
        tenantId,
        userId: null,
        approvalChannels: ['EMAIL'],
        outcomeChannels: ['BELL'],
      },
    ]);
    await service.turnOnChatForNewLink(tenantId, userId);
    const saved = prefs.save.mock.calls[0][0];
    expect(saved.approvalChannels).toEqual(['EMAIL', 'CHAT']);
    expect(saved.outcomeChannels).toEqual(['BELL', 'CHAT']);
  });

  it('leaves a choice the person made alone', async () => {
    const { service, prefs } = make([
      { tenantId, userId, approvalChannels: ['EMAIL'], outcomeChannels: [] },
    ]);
    await expect(service.turnOnChatForNewLink(tenantId, userId)).resolves.toBe(
      'OWN_CHOICE',
    );
    expect(prefs.save).not.toHaveBeenCalled();
  });

  it('does nothing when chat is already on', async () => {
    const { service, prefs } = make([
      {
        tenantId,
        userId: null,
        approvalChannels: ['CHAT'],
        outcomeChannels: ['CHAT'],
      },
    ]);
    await expect(service.turnOnChatForNewLink(tenantId, userId)).resolves.toBe(
      'ALREADY',
    );
    expect(prefs.save).not.toHaveBeenCalled();
  });
});
