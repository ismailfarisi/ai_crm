import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PERMISSIONS } from '@saas/shared';
import { TeamsService } from './teams.service';

const tenantId = '11111111-1111-1111-1111-111111111111';
const admin = {
  id: 'user-admin',
  level: 10,
  isOwner: false,
  permissions: [PERMISSIONS.USER_UPDATE],
} as any;

function makeService(extraUsers: any[] = []) {
  const now = new Date('2026-10-01T10:00:00Z');
  const team: any = {
    id: 'team-1',
    tenantId,
    name: 'Print',
    leadId: null,
    lead: null,
    createdAt: now,
    updatedAt: now,
  };
  const lead: any = {
    id: 'user-lead',
    tenantId,
    firstName: 'Lee',
    lastName: 'Dee',
    email: 'lee@example.test',
    roles: [],
  };

  const existsBuilder = () => {
    const b: any = {
      where: () => b,
      andWhere: () => b,
      getExists: async () => false,
    };
    return b;
  };

  // Writes made inside the transaction. The outer repositories' write methods
  // are there only so a test can show they were *not* used.
  const txTeams = {
    create: jest.fn((dto: any) => ({ ...dto })),
    save: jest.fn(async (row: any) => ({
      ...row,
      id: row.id ?? 'team-new',
      createdAt: now,
      updatedAt: now,
    })),
    softRemove: jest.fn(async (row: any) => row),
  };
  const txUsers = { update: jest.fn(async () => ({ affected: 1 })) };
  const txManager = {
    getRepository: jest.fn((entity: any) =>
      entity?.name === 'Team' ? txTeams : txUsers,
    ),
  };

  const teams = {
    findOne: jest.fn(async ({ where }: any) =>
      where.tenantId === tenantId ? { ...team, id: where.id } : null,
    ),
    create: jest.fn((dto: any) => ({ ...dto })),
    save: jest.fn(),
    softRemove: jest.fn(),
    createQueryBuilder: jest.fn(existsBuilder),
    manager: { transaction: jest.fn(async (cb: any) => cb(txManager)) },
  };
  const users = {
    findOne: jest.fn(async ({ where }: any) =>
      where.tenantId !== tenantId
        ? null
        : ([lead, ...extraUsers].find((u) => u.id === where.id) ?? null),
    ),
    count: jest.fn(async () => 1),
    update: jest.fn(),
  };

  const service = new TeamsService(teams as any, users as any);
  return { service, teams, users, txTeams, txUsers };
}

describe('TeamsService', () => {
  it('saves a new team and moves its lead into it in one transaction', async () => {
    // Separately, a failure after the team was saved left a team whose lead
    // was not a member of it.
    const { service, teams, users, txTeams, txUsers } = makeService();

    await service.createTeam(tenantId, admin, {
      name: 'Finishing',
      leadId: 'user-lead',
    } as any);

    expect(teams.manager.transaction).toHaveBeenCalledTimes(1);
    expect(txTeams.save).toHaveBeenCalled();
    expect(txUsers.update).toHaveBeenCalledWith(
      { id: 'user-lead', tenantId },
      { teamId: 'team-new', managerId: null },
    );
    expect(teams.save).not.toHaveBeenCalled();
    expect(users.update).not.toHaveBeenCalled();
  });

  it('changes a team lead and their membership in one transaction', async () => {
    const { service, teams, users, txTeams, txUsers } = makeService();

    await service.updateTeam(tenantId, admin, 'team-1', {
      leadId: 'user-lead',
    } as any);

    expect(teams.manager.transaction).toHaveBeenCalledTimes(1);
    expect(txUsers.update).toHaveBeenCalledWith(
      { id: 'user-lead', tenantId },
      { teamId: 'team-1', managerId: null },
    );
    expect(txTeams.save).toHaveBeenCalled();
    expect(teams.save).not.toHaveBeenCalled();
    expect(users.update).not.toHaveBeenCalled();
  });

  it('releases the members and removes the team in one transaction', async () => {
    // Separately, a failed remove after the members were released left a
    // live team with nobody in it.
    const { service, teams, users, txTeams, txUsers } = makeService();

    await service.deleteTeam(tenantId, admin, 'team-1');

    expect(teams.manager.transaction).toHaveBeenCalledTimes(1);
    expect(txUsers.update).toHaveBeenCalledWith(
      { tenantId, teamId: 'team-1' },
      { teamId: null, managerId: null },
    );
    expect(txTeams.softRemove).toHaveBeenCalled();
    expect(teams.softRemove).not.toHaveBeenCalled();
    expect(users.update).not.toHaveBeenCalled();
  });

  describe('escalation checks shared with UsersService.assignTeam', () => {
    const adminRole = {
      id: 'role-admin',
      level: 10,
      isSystem: true,
      grantsAllPermissions: false,
      permissions: [],
    };
    const memberRole = { ...adminRole, id: 'role-member', level: 30 };
    const billingRole = {
      id: 'role-billing',
      level: 100,
      isSystem: false,
      grantsAllPermissions: false,
      permissions: [{ key: PERMISSIONS.ORG_MANAGE_BILLING }],
    };
    const person = (id: string, roles: any[], teamId: string | null = null) => ({
      id,
      tenantId,
      firstName: id,
      lastName: 'X',
      email: `${id}@example.test`,
      roles,
      teamId,
      createdAt: new Date(),
    });
    const peer = person('user-peer', [adminRole]);
    const member = person('user-member', [memberRole], 'team-9');
    const clerk = person('user-clerk', [billingRole]);
    const self = person('user-admin', [adminRole]);

    it('will not move a member at or above the actor', async () => {
      const { service, users } = makeService([peer]);
      await expect(
        service.setMemberTeam(tenantId, admin, 'team-1', peer.id, 'team-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(users.update).not.toHaveBeenCalled();
    });

    it('will not move a custom-role holder whose permissions outreach the actor', async () => {
      const { service, users } = makeService([clerk]);
      await expect(
        service.setMemberTeam(tenantId, admin, 'team-1', clerk.id, 'team-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(users.update).not.toHaveBeenCalled();
    });

    it('will not let the actor change their own team', async () => {
      const { service, users } = makeService([self]);
      await expect(
        service.setMemberTeam(tenantId, admin, 'team-1', self.id, 'team-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(users.update).not.toHaveBeenCalled();
    });

    it('rejects a body teamId that differs from the team in the address', async () => {
      const { service, users } = makeService([member]);
      await expect(
        service.setMemberTeam(tenantId, admin, 'team-1', member.id, 'team-2'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(users.update).not.toHaveBeenCalled();
    });

    it('only removes a member from the team in the address', async () => {
      const { service, users } = makeService([member]);
      await expect(
        service.setMemberTeam(tenantId, admin, 'team-1', member.id, null),
      ).rejects.toBeInstanceOf(BadRequestException);
      await service.setMemberTeam(tenantId, admin, 'team-9', member.id, null);
      expect(users.update).toHaveBeenCalledWith(
        { id: member.id },
        { teamId: null, managerId: null },
      );
    });

    it('moves a lower member into the team in the address', async () => {
      const { service, users } = makeService([member]);
      await service.setMemberTeam(tenantId, admin, 'team-1', member.id, 'team-1');
      expect(users.update).toHaveBeenCalledWith(
        { id: member.id },
        { teamId: 'team-1', managerId: null },
      );
    });

    it('will not make a peer the lead of a new team', async () => {
      const { service, txUsers } = makeService([peer]);
      await expect(
        service.createTeam(tenantId, admin, {
          name: 'Finishing',
          leadId: peer.id,
        } as any),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(txUsers.update).not.toHaveBeenCalled();
    });

    it('will not let the actor make themselves lead of a team', async () => {
      const { service, txUsers } = makeService([self]);
      await expect(
        service.updateTeam(tenantId, admin, 'team-1', {
          leadId: self.id,
        } as any),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(txUsers.update).not.toHaveBeenCalled();
    });
  });
});
