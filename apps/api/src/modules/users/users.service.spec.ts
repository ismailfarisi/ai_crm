import { ForbiddenException } from '@nestjs/common';
import { PERMISSIONS } from '@saas/shared';
import { UsersService } from './users.service';

const ORG_ID = '11111111-1111-1111-1111-111111111111';

const role = (overrides: Record<string, unknown>) => ({
  id: 'role',
  name: 'Role',
  slug: 'role',
  level: 30,
  isSystem: true,
  grantsAllPermissions: false,
  permissions: [],
  ...overrides,
});

const memberRole = role({ id: 'member', name: 'Member', slug: 'member', level: 30 });
const viewerRole = role({ id: 'viewer', name: 'Viewer', slug: 'viewer', level: 40 });
// Custom roles all sit at level 100, below every system role.
const billingRole = role({
  id: 'billing',
  name: 'Billing clerk',
  slug: 'billing-clerk',
  level: 100,
  isSystem: false,
  permissions: [{ key: PERMISSIONS.ORG_MANAGE_BILLING }],
});

const admin = {
  id: 'admin',
  level: 10,
  isOwner: false,
  permissions: [PERMISSIONS.USER_UPDATE, PERMISSIONS.USER_ASSIGN_ROLE],
};
// A member-level actor that was given user:update through a custom role.
const memberWithUserUpdate = {
  id: 'member-actor',
  level: 30,
  isOwner: false,
  permissions: [PERMISSIONS.USER_UPDATE],
};

function makeService(target: Record<string, unknown>, roles: unknown[] = []) {
  const user = {
    id: 'target',
    tenantId: ORG_ID,
    email: 't@example.test',
    firstName: 'T',
    lastName: 'User',
    isActive: true,
    createdAt: new Date(),
    teamId: null,
    managerId: null,
    ...target,
  };
  const users = {
    findOne: jest.fn(async () => user),
    save: jest.fn(async (u: unknown) => u),
  };
  const rbac = {
    findRolesByIds: jest.fn(async () => roles),
    invalidate: jest.fn(),
  };
  const service = new UsersService(
    users as never,
    {} as never,
    rbac as never,
    {} as never,
  );
  return { service, users, rbac };
}

describe('UsersService escalation checks', () => {
  it('refuses assigning a custom role with permissions the actor lacks', async () => {
    const { service, users } = makeService({ roles: [viewerRole] }, [
      billingRole,
    ]);
    await expect(
      service.assignRoles(ORG_ID, admin, 'target', { roleIds: ['billing'] }),
    ).rejects.toThrow(/org:manage_billing/);
    expect(users.save).not.toHaveBeenCalled();
  });

  it('still lets an admin assign a system role below them', async () => {
    const { service, users } = makeService({ roles: [viewerRole] }, [
      memberRole,
    ]);
    await service.assignRoles(ORG_ID, admin, 'target', {
      roleIds: ['member'],
    });
    expect(users.save).toHaveBeenCalled();
  });

  it('refuses a member-level actor deactivating someone whose custom role outreaches them', async () => {
    const { service, users } = makeService({ roles: [billingRole] });
    await expect(
      service.setActive(ORG_ID, memberWithUserUpdate, 'target', false),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(users.save).not.toHaveBeenCalled();
  });

  it('refuses moving such a user to another team', async () => {
    const { service, users } = makeService({ roles: [billingRole] });
    await expect(
      service.assignTeam(ORG_ID, memberWithUserUpdate, 'target', null),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(users.save).not.toHaveBeenCalled();
  });

  it('lets an actor deactivate a lower user who holds nothing beyond them', async () => {
    const { service, users } = makeService({ roles: [viewerRole] });
    await service.setActive(ORG_ID, memberWithUserUpdate, 'target', false);
    expect(users.save).toHaveBeenCalled();
  });

  it('loads the target roles with their permissions', async () => {
    const { service, users } = makeService({ roles: [viewerRole] });
    await service.setActive(ORG_ID, admin, 'target', false);
    expect(users.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        relations: { roles: { permissions: true } },
      }),
    );
  });
});
