import { PERMISSIONS } from '@saas/shared';
import { ChannelProviderType } from '../entities/channel-config.entity';
import { ChaserSendSkill, type ChaserSender } from './chaser-send.skill';
import type { SkillContext } from './skill.types';

const ctx = (permissions: string[]): SkillContext => ({
  organizationId: 'org-1',
  userId: 'user-1',
  provider: ChannelProviderType.WHATSAPP_META,
  senderIdentifier: '+971500000000',
  permissions: permissions as SkillContext['permissions'],
  message: 'YES',
});

const resolved = {
  chaserId: 'chaser-1',
  toEmail: 'ap@client.ae',
  subject: 'Invoice INV-1',
};

describe('ChaserSendSkill', () => {
  let sender: jest.Mocked<ChaserSender>;
  let skill: ChaserSendSkill;

  beforeEach(() => {
    sender = {
      send: jest
        .fn()
        .mockResolvedValue({ reply: 'Sent the follow-up to ap@client.ae.' }),
      permissionFor: jest.fn().mockResolvedValue(PERMISSIONS.INVOICE_MANAGE),
    };
    skill = new ChaserSendSkill(() => sender);
  });

  it('is never offered to the router, on any surface', () => {
    expect(skill.surfaces).toEqual([]);
  });

  it('cannot be started from a typed message', async () => {
    await expect(skill.resolve()).resolves.toMatchObject({ kind: 'refused' });
  });

  it('sends on YES for someone with the permission the follow-up needs', async () => {
    const outcome = await skill.execute(
      resolved,
      ctx([PERMISSIONS.QUOTE_READ, PERMISSIONS.INVOICE_MANAGE]),
    );
    expect(sender.send).toHaveBeenCalledWith('org-1', 'chaser-1', 'user-1');
    expect(outcome.reply).toContain('Sent');
  });

  it('does not send for someone without it', async () => {
    const outcome = await skill.execute(
      resolved,
      ctx([PERMISSIONS.QUOTE_READ]),
    );
    expect(sender.send).not.toHaveBeenCalled();
    expect(outcome.reply).toContain('permission');
  });

  it('says so when the follow-up is gone', async () => {
    sender.permissionFor.mockResolvedValue(null);
    const outcome = await skill.execute(
      resolved,
      ctx([PERMISSIONS.INVOICE_MANAGE]),
    );
    expect(sender.send).not.toHaveBeenCalled();
    expect(outcome.reply).toContain('no longer there');
  });

  it('fails loudly where nothing can send follow-ups', async () => {
    skill = new ChaserSendSkill(() => null);
    await expect(
      skill.execute(resolved, ctx([PERMISSIONS.INVOICE_MANAGE])),
    ).rejects.toThrow();
  });

  it('shows who it goes to before the YES', async () => {
    await expect(skill.preview(resolved)).resolves.toContain('to ap@client.ae');
  });
});
