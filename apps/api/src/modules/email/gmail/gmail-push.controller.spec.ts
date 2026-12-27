import { JwtService } from '@nestjs/jwt';
import { GmailPushController } from './gmail-push.controller';

describe('Gmail push', () => {
  afterEach(() => jest.restoreAllMocks());
  function setup() {
    const settings: Record<string, string> = {
      'google.pushAudience': 'endpoint',
      'google.pushServiceAccount': 'push@example.com',
      'google.pushTopic': 'topic',
    };
    const sync = { syncAccount: jest.fn() };
    const account = { id: 'account', tenantId: 'org' };
    const accounts = { find: jest.fn().mockResolvedValue([account]) };
    const context = {
      runAsSystem: (fn: () => unknown) => fn(),
      runWithTenant: jest.fn((_org, fn) => fn()),
    };
    const gmail = { watchInbox: jest.fn() };
    const controller = new GmailPushController(
      { get: (k: string) => settings[k] } as never,
      context as never,
      accounts as never,
      gmail as never,
      sync as never,
    );
    return { controller, accounts, context, sync, account, gmail };
  }
  const body = {
    message: {
      data: Buffer.from(
        JSON.stringify({ emailAddress: 'me@example.com', historyId: '987' }),
      ).toString('base64url'),
    },
  };
  it('refuses unsigned requests before looking up any mailbox', async () => {
    const { controller, accounts } = setup();
    await expect(controller.push('', body)).rejects.toMatchObject({
      status: 401,
    });
    expect(accounts.find).not.toHaveBeenCalled();
  });
  it('requires the configured service account and treats the payload only as a sync hint', async () => {
    const { controller, accounts, context, sync, account } = setup();
    jest
      .spyOn(JwtService.prototype, 'decode')
      .mockReturnValue({ header: { kid: 'test' } });
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(Response.json({ test: 'public key' }));
    const verify = jest
      .spyOn(JwtService.prototype, 'verifyAsync')
      .mockResolvedValueOnce({
        email: 'other@example.com',
        email_verified: true,
        exp: 1,
      })
      .mockResolvedValueOnce({
        email: 'push@example.com',
        email_verified: true,
        exp: 1,
      });
    await expect(controller.push('Bearer test', body)).rejects.toMatchObject({
      status: 401,
    });
    expect(accounts.find).not.toHaveBeenCalled();
    await controller.push('Bearer test', body);
    expect(verify).toHaveBeenCalledWith(
      'test',
      expect.objectContaining({ audience: 'endpoint', algorithms: ['RS256'] }),
    );
    expect(accounts.find).toHaveBeenCalledWith({
      where: {
        emailAddress: 'me@example.com',
        providerType: 'GMAIL_OAUTH',
        syncStatus: 'ACTIVE',
        tenantId: expect.anything(),
      },
    });
    expect(context.runWithTenant).toHaveBeenCalledWith(
      'org',
      expect.any(Function),
    );
    expect(sync.syncAccount).toHaveBeenCalledWith(account);
  });
  it('renews once within a day', async () => {
    const { controller, gmail } = setup();
    await controller.renew();
    await controller.renew();
    expect(gmail.watchInbox).toHaveBeenCalledTimes(1);
  });
});
