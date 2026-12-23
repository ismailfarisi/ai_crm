import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  PERMISSIONS,
  type CreateTeamInput,
  type TeamDto,
  type UpdateTeamInput,
  type UserDto,
} from '@saas/shared';
import {
  assertActorOutranks,
  type RbacActor,
} from '@/modules/rbac/escalation';
import { User } from '@/modules/users/entities/user.entity';
import { Team } from './entities/team.entity';

@Injectable()
export class TeamsService {
  constructor(
    @InjectRepository(Team) private readonly teams: Repository<Team>,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  async listTeams(organizationId: string): Promise<TeamDto[]> {
    const teams = await this.teams.find({
      where: { tenantId: organizationId },
      relations: { lead: true },
      order: { name: 'ASC' },
    });

    // A single count query avoids an N+1 over the members relation.
    const memberCounts = await this.users
      .createQueryBuilder('user')
      .select('user.teamId', 'teamId')
      .addSelect('COUNT(*)', 'count')
      .where('user.tenantId = :organizationId', { organizationId })
      .andWhere('user.teamId IS NOT NULL')
      .groupBy('user.teamId')
      .getRawMany<{ teamId: string; count: string }>();

    const counts = new Map(
      memberCounts.map((row) => [row.teamId, Number(row.count)]),
    );

    return teams.map((team) => this.toDto(team, counts.get(team.id) ?? 0));
  }

  async getTeam(organizationId: string, teamId: string): Promise<TeamDto> {
    const team = await this.findTeam(organizationId, teamId);
    const memberCount = await this.users.count({
      where: { tenantId: organizationId, teamId: team.id },
    });
    return this.toDto(team, memberCount);
  }

  async createTeam(
    organizationId: string,
    actor: RbacActor,
    input: CreateTeamInput,
  ): Promise<TeamDto> {
    this.assertCanManageTeams(actor);

    await this.ensureUniqueName(organizationId, input.name);

    let lead: User | null = null;
    if (input.leadId) {
      lead = await this.findMemberInOrg(organizationId, input.leadId);
      // Making someone lead moves them into the team.
      this.assertCanMoveMember(actor, lead);
    }

    // The team and its lead's membership commit together: saved apart, a
    // failure in between left a team led by someone who was not in it.
    const saved = await this.teams.manager.transaction(async (manager) => {
      const teams = manager.getRepository(Team);
      const team = await teams.save(
        teams.create({
          tenantId: organizationId,
          name: input.name.trim(),
          leadId: lead?.id ?? null,
        }),
      );

      // The lead is a member of their own team and reports to nobody below
      // admin.
      if (lead) {
        await manager
          .getRepository(User)
          .update(
            { id: lead.id, tenantId: organizationId },
            { teamId: team.id, managerId: null },
          );
      }
      return team;
    });

    return this.getTeam(organizationId, saved.id);
  }

  async updateTeam(
    organizationId: string,
    actor: RbacActor,
    teamId: string,
    input: UpdateTeamInput,
  ): Promise<TeamDto> {
    this.assertCanManageTeams(actor);
    const team = await this.findTeam(organizationId, teamId);

    if (input.name !== undefined && input.name.trim() !== team.name) {
      await this.ensureUniqueName(organizationId, input.name, teamId);
      team.name = input.name.trim();
    }

    let newLead: User | null = null;
    if (input.leadId !== undefined) {
      if (input.leadId === null) {
        // Clear the lead; they stay a member of the team.
        team.leadId = null;
        team.lead = null;
      } else {
        newLead = await this.findMemberInOrg(organizationId, input.leadId);
        this.assertCanMoveMember(actor, newLead);
        team.leadId = newLead.id;
        team.lead = newLead;
      }
    }

    // The new lead's membership and the team row commit together, so a team
    // is never left led by someone outside it.
    const saved = await this.teams.manager.transaction(async (manager) => {
      if (newLead) {
        // New lead joins the team; the previous lead stays a member.
        await manager
          .getRepository(User)
          .update(
            { id: newLead.id, tenantId: organizationId },
            { teamId: team.id, managerId: null },
          );
      }
      return manager.getRepository(Team).save(team);
    });
    return this.getTeam(organizationId, saved.id);
  }

  async deleteTeam(
    organizationId: string,
    actor: RbacActor,
    teamId: string,
  ): Promise<void> {
    this.assertCanManageTeams(actor);
    const team = await this.findTeam(organizationId, teamId);

    // Soft delete; members keep existing, their teamId is cleared so nobody is
    // stranded in a deleted team. One transaction, so a failure cannot leave
    // a live team with its members released, or the reverse.
    await this.teams.manager.transaction(async (manager) => {
      await manager
        .getRepository(User)
        .update(
          { tenantId: organizationId, teamId: team.id },
          { teamId: null, managerId: null },
        );
      await manager.getRepository(Team).softRemove(team);
    });
  }

  /**
   * Put a member into the team in the address (`teamId` equal to it), or take
   * them out of it (`teamId` null). Returns the updated user.
   */
  async setMemberTeam(
    organizationId: string,
    actor: RbacActor,
    routeTeamId: string,
    userId: string,
    teamId: string | null,
  ): Promise<UserDto> {
    // The address names the team; a body naming a different one is a mistake,
    // not a second way to move people around.
    if (teamId !== null && teamId !== routeTeamId) {
      throw new BadRequestException(
        'teamId must be the team in the address, or null to remove the member',
      );
    }
    const routeTeam = await this.findTeam(organizationId, routeTeamId);
    const user = await this.findMemberInOrg(organizationId, userId);
    if (teamId === null && user.teamId !== routeTeam.id) {
      throw new BadRequestException('This member is not in that team');
    }

    // A team lead can move members within their own team; owners/admins can move anyone.
    const managingOwnTeam =
      teamId !== null && (await this.isLeadOf(organizationId, actor, teamId));
    if (!managingOwnTeam) {
      this.assertCanManageTeams(actor);
    }
    this.assertCanMoveMember(actor, user);

    if (teamId) {
      const team = routeTeam;
      if (team.leadId === user.id) {
        throw new BadRequestException(
          'Reassign the team lead before moving them to another team',
        );
      }
      await this.users.update(
        { id: user.id },
        { teamId: team.id, managerId: null },
      );
    } else {
      await this.users.update(
        { id: user.id },
        { teamId: null, managerId: null },
      );
    }

    return this.toUserDto(await this.findMemberInOrg(organizationId, user.id));
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private async findTeam(
    organizationId: string,
    teamId: string,
  ): Promise<Team> {
    const team = await this.teams.findOne({
      where: { id: teamId, tenantId: organizationId },
      relations: { lead: true },
    });
    if (!team) {
      throw new NotFoundException('Team not found');
    }
    return team;
  }

  private async findMemberInOrg(
    organizationId: string,
    userId: string,
  ): Promise<User> {
    const user = await this.users.findOne({
      where: { id: userId, tenantId: organizationId },
      // Permissions too, for the escalation check in assertCanMoveMember.
      relations: { roles: { permissions: true } },
    });
    if (!user) {
      throw new NotFoundException('User not found in this organization');
    }
    return user;
  }

  private async ensureUniqueName(
    organizationId: string,
    name: string,
    excludeId?: string,
  ): Promise<void> {
    const trimmed = name.trim();
    const qb = this.teams
      .createQueryBuilder('team')
      .where('team.tenantId = :organizationId', { organizationId })
      .andWhere('LOWER(team.name) = LOWER(:name)', { name: trimmed });
    if (excludeId) {
      qb.andWhere('team.id != :excludeId', { excludeId });
    }
    if (await qb.getExists()) {
      throw new BadRequestException(`A team named "${trimmed}" already exists`);
    }
  }

  /** Owner, or anyone holding `user:update`, can manage teams. */
  private assertCanManageTeams(actor: RbacActor): void {
    if (actor.isOwner) return;
    if (!actor.permissions.includes(PERMISSIONS.USER_UPDATE)) {
      throw new ForbiddenException('You cannot manage teams');
    }
  }

  /**
   * The same rules as UsersService.assignTeam: nobody changes their own team,
   * and nobody moves a member at or above them.
   */
  private assertCanMoveMember(actor: RbacActor, member: User): void {
    if (member.id === actor.id) {
      throw new ForbiddenException('You cannot change your own team');
    }
    assertActorOutranks(actor, member.roles ?? []);
  }

  /** Whether the given actor leads the given team. */
  private async isLeadOf(
    organizationId: string,
    actor: RbacActor,
    teamId: string,
  ): Promise<boolean> {
    const team = await this.findTeam(organizationId, teamId);
    return team.leadId !== null && team.leadId === actor.id;
  }

  private toDto(team: Team, memberCount: number): TeamDto {
    return {
      id: team.id,
      name: team.name,
      lead: team.lead
        ? {
            id: team.lead.id,
            firstName: team.lead.firstName,
            lastName: team.lead.lastName,
            fullName: `${team.lead.firstName} ${team.lead.lastName}`.trim(),
            email: team.lead.email,
          }
        : null,
      memberCount,
      createdAt: team.createdAt.toISOString(),
      updatedAt: team.updatedAt.toISOString(),
    };
  }

  private toUserDto(user: User): UserDto {
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      fullName: `${user.firstName} ${user.lastName}`.trim(),
      isActive: user.isActive,
      lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
      createdAt: user.createdAt.toISOString(),
      roles: (user.roles ?? []).map((role) => ({
        id: role.id,
        name: role.name,
        slug: role.slug,
        isSystem: role.isSystem,
        level: role.level,
      })),
      teamId: user.teamId ?? null,
      managerId: user.managerId ?? null,
    };
  }
}
