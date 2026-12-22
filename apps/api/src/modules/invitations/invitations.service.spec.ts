import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { Invitation } from './entities/invitation.entity';
import { InvitationsService } from './invitations.service';

const ORG_ID = '11111111-1111-1111-1111-111111111111';
const TEAM_ID = '22222222-2222-2222-2222-222222222222';

const adminRole = {
  id: '33333333-3333-3333-3333-333333333333',
  name: 'Admin',
  level: 10,
  isSystem: true,
  grantsAllPermissions: false,
  permissions: [],
};
const ownerRole = {
  id: '55555555-5555-5555-5555-555555555555',
  name: 'Owner',
  level: 0,
  isSystem: true,
  grantsAllPermissions: true,
  permissions: [],
};
const memberRole = {
  id: '66666666-6666-6666-6666-666666666666',
  name: 'Member',
  level: 30,
  isSystem: true,
  grantsAllPermissions: false,
  permissions: [],
};
// Custom roles all sit at level 100, below every system role.
const billingRole = {
  id: '77777777-7777-7777-7777-777777777777',
  name: 'Billing clerk',
  level: 100,
  isSystem: false,
  grantsAllPermissions: false,
  permissions: [{ key: 'org:manage_billing' }, { key: 'contact:read' }],
};

const ownerActor = {
  id: 'actor-1',
  level: 0,
  isOwner: true,
  permissions: [],
  firstName: 'Ada',
  lastName: 'Owner',
};
const adminActor = {
  id: 'actor-2',
  level: 10,
  isOwner: false,
  permissions: ['contact:read', 'user:create'],
  firstName: 'Ann',
  lastName: 'Admin',
} as never as typeof ownerActor;

const configStub = {
  get: jest.fn((key: string) => {
    // `publicWebUrl` is the one origin customers and invitees are linked to.
    // `webOrigin` stays a CORS allow-list, whose first entry on staging is a
    // `staging.` host that has no business appearing in an invite email.
    if (key === 'publicWebUrl') return 'http://localhost:3000';
    if (key === 'webOrigin') return ['http://localhost:3000'];
    return undefined;
  }),
} as unknown as ConfigService;

const mail = {
  sendInvite: jest.fn().mockResolvedValue(undefined),
  name: 'console',
};

function makeService(
  overrides: Partial<
    Record<
      'invitations' | 'teams' | 'organizations' | 'rbac' | 'users',
      unknown
    >
  > = {},
) {
  const invitations = (overrides.invitations ?? {
    findOne: jest.fn().mockResolvedValue(null),
    save: jest.fn(async (inv) => ({
      id: 'id-1',
      createdAt: new Date(),
      ...inv,
    })),
    create: jest.fn((inv) => inv),
    find: jest.fn().mockResolvedValue([]),
    remove: jest.fn().mockResolvedValue(undefined),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    manager: {},
  }) as unknown as Repository<Invitation>;

  const teams = (overrides.teams ?? {
    findOne: jest.fn().mockResolvedValue({ id: TEAM_ID }),
  }) as unknown as Repository<never>;

  const organizations = (overrides.organizations ?? {
    findOne: jest.fn().mockResolvedValue({ name: 'Acme' }),
  }) as unknown as Repository<never>;

  const rbac = (overrides.rbac ?? {
    findRolesByIds: jest.fn().mockResolvedValue([adminRole]),
  }) as unknown as Parameters<
    ConstructorParameters<typeof InvitationsService>[0]
  >[3];

  const users = (overrides.users ?? {
    emailExists: jest.fn().mockResolvedValue(false),
  }) as unknown as Parameters<
    ConstructorParameters<typeof InvitationsService>[0]
  >[4];

  const tenantContext = {
    runAsSystem: jest.fn(async (cb: () => unknown) => cb()),
    runWithTenant: jest.fn(async (_id: string, cb: () => unknown) => cb()),
    getTenantId: jest.fn().mockReturnValue(ORG_ID),
    isSystem: jest.fn().mockReturnValue(false),
  };

  return new InvitationsService(
    invitations,
    teams,
    organizations,
    rbac,
    users,
    mail as never,
    configStub,
    tenantContext as never,
  );
}

describe('InvitationsService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('createInvitation', () => {
    const actor = ownerActor;
    const input = {
      email: 'new@example.com',
      firstName: 'New',
      lastName: 'Person',
      roleIds: [adminRole.id],
      teamId: null,
    };

    it('creates a pending invitation and emails it', async () => {
      const service = makeService();
      const dto = await service.createInvitation(ORG_ID, actor, input);

      expect(dto.email).toBe('new@example.com');
      expect(dto.expiresAt).toBeTruthy();
      expect(mail.sendInvite).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'new@example.com',
          organizationName: 'Acme',
          acceptUrl: expect.stringContaining(
            'http://localhost:3000/accept-invite?token=',
          ),
        }),
      );
    });

    it('rejects when the email already has an account', async () => {
      const users = { emailExists: jest.fn().mockResolvedValue(true) };
      const service = makeService({ users });
      await expect(
        service.createInvitation(ORG_ID, actor, input),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mail.sendInvite).not.toHaveBeenCalled();
    });

    it('blocks inviting someone into a role at or above the actor level', async () => {
      const rbac = { findRolesByIds: jest.fn().mockResolvedValue([ownerRole]) };
      const service = makeService({ rbac });
      // An admin (level 10) trying to invite someone into Owner (level 0).
      await expect(
        service.createInvitation(ORG_ID, adminActor, input),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('blocks inviting into a custom role with permissions the actor lacks', async () => {
      // Custom roles sit at level 100, so the level rule alone let an admin
      // hand out org:manage_billing.
      const rbac = { findRolesByIds: jest.fn().mockResolvedValue([billingRole]) };
      const service = makeService({ rbac });
      await expect(
        service.createInvitation(ORG_ID, adminActor, {
          ...input,
          roleIds: [billingRole.id],
        }),
      ).rejects.toThrow(/org:manage_billing/);
      expect(mail.sendInvite).not.toHaveBeenCalled();
    });

    it('lets an actor invite into a custom role whose permissions they hold', async () => {
      const clerk = { ...billingRole, permissions: [{ key: 'contact:read' }] };
      const rbac = { findRolesByIds: jest.fn().mockResolvedValue([clerk]) };
      const service = makeService({ rbac });
      await expect(
        service.createInvitation(ORG_ID, adminActor, {
          ...input,
          roleIds: [clerk.id],
        }),
      ).resolves.toMatchObject({ email: 'new@example.com' });
    });

    it('rejects an unknown team', async () => {
      const teams = { findOne: jest.fn().mockResolvedValue(null) };
      const service = makeService({ teams });
      await expect(
        service.createInvitation(ORG_ID, actor, { ...input, teamId: TEAM_ID }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('resendInvitation', () => {
    const pending = (overrides: Record<string, unknown> = {}) => ({
      id: 'inv-1',
      email: 'new@example.com',
      firstName: 'New',
      lastName: 'Person',
      roleIds: [ownerRole.id],
      teamId: null,
      tenantId: ORG_ID,
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
      tokenHash: 'hash',
      ...overrides,
    });

    function serviceWith(invitation: unknown, roles: unknown[]) {
      const invitations = {
        findOne: jest.fn().mockResolvedValue(invitation),
        save: jest.fn(async (inv) => inv),
      };
      const rbac = { findRolesByIds: jest.fn().mockResolvedValue(roles) };
      return {
        invitations,
        service: makeService({ invitations, rbac }),
      };
    }

    it('refuses an admin re-sending an Owner invite, and hands back no link', async () => {
      const { service, invitations } = serviceWith(pending(), [ownerRole]);
      await expect(
        service.resendInvitation(ORG_ID, 'inv-1', adminActor),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(invitations.save).not.toHaveBeenCalled();
      expect(mail.sendInvite).not.toHaveBeenCalled();
    });

    it('refuses re-sending a custom role carrying permissions the actor lacks', async () => {
      const { service } = serviceWith(
        pending({ roleIds: [billingRole.id] }),
        [billingRole],
      );
      await expect(
        service.resendInvitation(ORG_ID, 'inv-1', adminActor),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(mail.sendInvite).not.toHaveBeenCalled();
    });

    it('does not revive an expired invite', async () => {
      const { service, invitations } = serviceWith(
        pending({
          roleIds: [memberRole.id],
          expiresAt: new Date(Date.now() - 1000),
        }),
        [memberRole],
      );
      await expect(
        service.resendInvitation(ORG_ID, 'inv-1', ownerActor),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(invitations.save).not.toHaveBeenCalled();
      expect(mail.sendInvite).not.toHaveBeenCalled();
    });

    it('re-sends a live invite the actor may grant, with a fresh link', async () => {
      const { service, invitations } = serviceWith(
        pending({ roleIds: [memberRole.id] }),
        [memberRole],
      );
      const dto = await service.resendInvitation(ORG_ID, 'inv-1', adminActor);
      expect(dto.acceptUrl).toContain('/accept-invite?token=');
      expect(invitations.save).toHaveBeenCalled();
      expect(mail.sendInvite).toHaveBeenCalledWith(
        expect.objectContaining({ inviterName: 'Ann Admin' }),
      );
    });
  });

  describe('consume', () => {
    const invitation = {
      id: 'inv-1',
      email: 'new@example.com',
      firstName: 'New',
      lastName: 'Person',
      roleIds: [adminRole.id],
      teamId: null,
      tenantId: ORG_ID,
      expiresAt: new Date(Date.now() + 60_000),
      tokenHash: 'hash',
    };

    it('returns the invitation and roles for a valid token', async () => {
      const invitations = {
        findOne: jest.fn().mockResolvedValue(invitation),
      } as unknown as Repository<Invitation>;
      const users = { emailExists: jest.fn().mockResolvedValue(false) };
      const rbac = { findRolesByIds: jest.fn().mockResolvedValue([adminRole]) };
      const service = makeService({ invitations, users, rbac });

      const result = await service.consume('valid-token');
      expect(result.invitation.id).toBe('inv-1');
      expect(result.roles).toHaveLength(1);
    });

    it('rejects an unknown token', async () => {
      const invitations = {
        findOne: jest.fn().mockResolvedValue(null),
      } as unknown as Repository<Invitation>;
      const service = makeService({ invitations });
      await expect(service.consume('nope')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects an expired invite', async () => {
      const invitations = {
        findOne: jest.fn().mockResolvedValue({
          ...invitation,
          expiresAt: new Date(Date.now() - 1000),
        }),
      } as unknown as Repository<Invitation>;
      const service = makeService({ invitations });
      await expect(service.consume('expired')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects when an account already exists for the invitee email', async () => {
      const invitations = {
        findOne: jest.fn().mockResolvedValue(invitation),
      } as unknown as Repository<Invitation>;
      const users = { emailExists: jest.fn().mockResolvedValue(true) };
      const service = makeService({ invitations, users });
      await expect(service.consume('taken')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });
});
