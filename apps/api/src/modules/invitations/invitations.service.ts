import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, IsNull, Repository } from 'typeorm';
import { createHash, randomBytes } from 'node:crypto';
import type {
  InvitationDto,
  InviteUserInput,
  OwnerInvitePayload,
  ResentInvitationDto,
} from '@saas/shared';
import type { AppConfig } from '@/config/configuration';
import { MailService } from '@/modules/mail/mail.service';
import { Organization } from '@/modules/organizations/entities/organization.entity';
import { COMPANY_SUSPENDED } from '@/modules/organizations/suspension';
import type { Role } from '@/modules/rbac/entities/role.entity';
import { RbacService } from '@/modules/rbac/rbac.service';
import {
  assertActorCanAssignRoles,
  type RbacActor,
} from '@/modules/rbac/escalation';
import { Team } from '@/modules/teams/entities/team.entity';
import { UsersService } from '@/modules/users/users.service';
import { TenantContextService } from '@/common/context/tenant-context.service';
import { Invitation } from './entities/invitation.entity';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

@Injectable()
export class InvitationsService {
  constructor(
    @InjectRepository(Invitation)
    private readonly invitations: Repository<Invitation>,
    @InjectRepository(Team) private readonly teams: Repository<Team>,
    @InjectRepository(Organization)
    private readonly organizations: Repository<Organization>,
    private readonly rbac: RbacService,
    private readonly users: UsersService,
    private readonly mail: MailService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly tenantContext: TenantContextService,
  ) {}

  /**
   * Creates a pending invitation and emails it. Role assignment is validated
   * like a direct role change: no role at or above the inviter's level, and no
   * custom role carrying a permission the inviter does not hold.
   */
  async createInvitation(
    organizationId: string,
    actor: RbacActor & { firstName: string; lastName: string },
    input: InviteUserInput,
  ): Promise<InvitationDto> {
    if (await this.users.emailExists(input.email)) {
      throw new BadRequestException(
        'An account with that email already exists',
      );
    }

    const pending = await this.invitations.findOne({
      where: {
        tenantId: organizationId,
        email: input.email.toLowerCase(),
        acceptedAt: IsNull(),
      },
    });
    if (pending && pending.expiresAt.getTime() > Date.now()) {
      throw new BadRequestException(
        'A pending invite already exists for that email',
      );
    }

    const roles = await this.rbac.findRolesByIds(organizationId, input.roleIds);
    assertActorCanAssignRoles(actor, roles);

    let teamId: string | null = null;
    if (input.teamId) {
      const team = await this.teams.findOne({
        where: { id: input.teamId, tenantId: organizationId },
      });
      if (!team) {
        throw new NotFoundException('Team not found');
      }
      teamId = team.id;
    }

    const rawToken = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
    const invitation = await this.invitations.save(
      this.invitations.create({
        tenantId: organizationId,
        email: input.email.toLowerCase(),
        firstName: input.firstName,
        lastName: input.lastName,
        roleIds: input.roleIds,
        teamId,
        tokenHash: this.hash(rawToken),
        expiresAt,
        invitedById: actor.id,
      }),
    );

    const organization = await this.organizationName(organizationId);
    await this.mail.sendInvite({
      to: invitation.email,
      organizationName: organization,
      inviterName:
        `${actor.firstName} ${actor.lastName}`.trim() || 'A teammate',
      acceptUrl: this.acceptUrl(rawToken),
      expiresAt,
    });

    return this.toDto(invitation);
  }

  /**
   * Re-sends an existing pending invitation's email with a fresh token, and
   * hands the caller the same link so they can pass it on by hand when the
   * mail does not arrive.
   *
   * The link is as good as the roles on the invite, so the caller must be
   * allowed to grant every one of them — exactly as if they were inviting
   * afresh. An expired invite is not revived: whoever sent it may have lost
   * the right to, so it has to be cancelled and sent again.
   */
  async resendInvitation(
    organizationId: string,
    invitationId: string,
    actor: RbacActor & { firstName: string; lastName: string },
  ): Promise<ResentInvitationDto> {
    const invitation = await this.findPending(organizationId, invitationId);

    if (invitation.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException(
        'This invite has expired. Cancel it and send a new invite.',
      );
    }

    const roles = await this.rbac.findRolesByIds(
      organizationId,
      invitation.roleIds,
    );
    assertActorCanAssignRoles(actor, roles);

    const rawToken = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
    invitation.tokenHash = this.hash(rawToken);
    invitation.expiresAt = expiresAt;
    await this.invitations.save(invitation);

    const organization = await this.organizationName(organizationId);
    const acceptUrl = this.acceptUrl(rawToken);
    await this.mail.sendInvite({
      to: invitation.email,
      organizationName: organization,
      inviterName:
        `${actor.firstName} ${actor.lastName}`.trim() || 'A teammate',
      acceptUrl,
      expiresAt,
    });

    return { ...this.toDto(invitation), acceptUrl };
  }

  /**
   * Invites the first owner of a company a platform admin set up. There is
   * nobody in the company to grant the role, so the usual grant check has no
   * one to compare against; the caller has made sure of that. Replaces any
   * earlier invite, whose link stops working.
   */
  async inviteFirstOwner(
    organization: Pick<Organization, 'id' | 'name'>,
    ownerRole: Pick<Role, 'id'>,
    inviter: { id: string; firstName: string; lastName: string },
    input: OwnerInvitePayload,
    manager: EntityManager,
  ): Promise<{
    acceptUrl: string;
    expiresAt: Date;
    send: () => Promise<void>;
  }> {
    const repo = manager.getRepository(Invitation);
    await repo.delete({ tenantId: organization.id, acceptedAt: IsNull() });
    const rawToken = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
    await repo.save(
      repo.create({
        tenantId: organization.id,
        email: input.email,
        firstName: input.firstName,
        lastName: input.lastName,
        roleIds: [ownerRole.id],
        teamId: null,
        tokenHash: this.hash(rawToken),
        expiresAt,
        invitedById: inviter.id,
      }),
    );
    const acceptUrl = this.acceptUrl(rawToken);
    return {
      acceptUrl,
      expiresAt,
      // Sent by the caller once its transaction has committed.
      send: () =>
        this.mail.sendInvite({
          to: input.email,
          organizationName: organization.name,
          inviterName: `${inviter.firstName} ${inviter.lastName}`.trim(),
          acceptUrl,
          expiresAt,
        }),
    };
  }

  /** Whether an invite really leaves the building, or is only logged. */
  get mailIsLive(): boolean {
    return this.mail.name !== 'console';
  }

  async listPending(organizationId: string): Promise<InvitationDto[]> {
    const invites = await this.invitations.find({
      where: { tenantId: organizationId, acceptedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });
    return invites.map((invitation) => this.toDto(invitation));
  }

  async cancelInvitation(
    organizationId: string,
    invitationId: string,
  ): Promise<void> {
    const invitation = await this.findPending(organizationId, invitationId);
    await this.invitations.remove(invitation);
  }

  /**
   * Consumes a raw token. Called by the public accept-invite endpoint. Returns
   * the organization and the roles/team to provision, so the auth flow can
   * create the user and sign them straight in.
   */
  async consume(rawToken: string): Promise<{
    invitation: Invitation;
    roles: Role[];
    organizationId: string;
  }> {
    return this.tenantContext.runAsSystem(async () => {
      const invitation = await this.invitations.findOne({
        where: { tokenHash: this.hash(rawToken), acceptedAt: IsNull() },
        relations: { organization: true },
      });

      if (!invitation) {
        throw new BadRequestException('This invite is not valid');
      }
      if (invitation.expiresAt.getTime() <= Date.now()) {
        throw new BadRequestException('This invite has expired');
      }
      if (invitation.organization?.suspendedAt) {
        throw new BadRequestException(COMPANY_SUSPENDED);
      }
      if (await this.users.emailExists(invitation.email)) {
        throw new BadRequestException(
          'An account already exists for this email — sign in instead',
        );
      }

      const roles = await this.rbac.findRolesByIds(
        invitation.tenantId,
        invitation.roleIds,
      );
      return { invitation, roles, organizationId: invitation.tenantId };
    });
  }

  /** Marks an invitation accepted once the invitee's account exists. */
  async markAccepted(invitationId: string): Promise<void> {
    await this.tenantContext.runAsSystem(async () => {
      await this.invitations.update(
        { id: invitationId },
        { acceptedAt: new Date() },
      );
    });
  }

  // ─── Internals ──────────────────────────────────────────────────────────────

  private async findPending(
    organizationId: string,
    invitationId: string,
  ): Promise<Invitation> {
    const invitation = await this.invitations.findOne({
      where: {
        id: invitationId,
        tenantId: organizationId,
        acceptedAt: IsNull(),
      },
    });
    if (!invitation) {
      throw new NotFoundException('Invitation not found');
    }
    return invitation;
  }

  private async organizationName(organizationId: string): Promise<string> {
    const org = await this.organizations.findOne({
      where: { id: organizationId },
    });
    return org?.name ?? 'the organization';
  }

  private acceptUrl(rawToken: string): string {
    const origin = this.config.get('publicWebUrl', { infer: true });
    return `${origin}/accept-invite?token=${encodeURIComponent(rawToken)}`;
  }

  private toDto(invitation: Invitation): InvitationDto {
    return {
      id: invitation.id,
      email: invitation.email,
      firstName: invitation.firstName,
      lastName: invitation.lastName,
      roleIds: invitation.roleIds,
      teamId: invitation.teamId,
      expiresAt: invitation.expiresAt.toISOString(),
      createdAt: invitation.createdAt.toISOString(),
    };
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
