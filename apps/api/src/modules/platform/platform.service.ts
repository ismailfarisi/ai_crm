import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, IsNull, Not } from 'typeorm';
import {
  SYSTEM_ROLES,
  type CompanyDetailDto,
  type CompanyEventDto,
  type CompanyQueryPayload,
  type CompanySubscriptionPayload,
  type CompanySummaryDto,
  type CompanyUserDto,
  type CreateCompanyPayload,
  type OwnerInviteDto,
  type OwnerInvitePayload,
  type PaginatedResult,
  type SubscriptionStatus,
} from '@saas/shared';
import { TenantContextService } from '@/common/context/tenant-context.service';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { likeContains } from '@/database/like.util';
import { AuthService } from '@/modules/auth/auth.service';
import { BillingService } from '@/modules/billing/billing.service';
import { Subscription } from '@/modules/billing/entities/billing.entity';
import { InvitationsService } from '@/modules/invitations/invitations.service';
import { Organization } from '@/modules/organizations/entities/organization.entity';
import { Role } from '@/modules/rbac/entities/role.entity';
import { User } from '@/modules/users/entities/user.entity';
import { UsersService } from '@/modules/users/users.service';

interface CompanyRow {
  id: string;
  name: string;
  country: string | null;
  created_at: Date;
  suspended_at: Date | null;
  owner_name: string | null;
  owner_email: string | null;
  owner_joined: boolean | null;
  active_users: number;
  last_sign_in_at: Date | null;
  status: SubscriptionStatus | null;
  plan_name: string | null;
  trial_ends_at: Date | null;
  ai_cost_usd: number;
}

/**
 * Counts, dates and people only. A company's customers, quotes and books are
 * its own, and nothing here reads them.
 */
const COMPANY_ROWS = `
  SELECT o."id", o."name", o."country", o."createdAt" AS created_at, o."suspended_at",
    owner."name" AS owner_name, owner."email" AS owner_email, owner."joined" AS owner_joined,
    people."active" AS active_users, people."last_sign_in_at",
    s."status", p."name" AS plan_name, s."trial_ends_at",
    (SELECT COALESCE(SUM(l."estimatedCostUsd"), 0)::float8 FROM "ai_usage_logs" l
      WHERE l."organizationId" = o."id"
        AND l."createdAt" >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS ai_cost_usd
  FROM "organizations" o
  LEFT JOIN "subscriptions" s ON s."tenant_id" = o."id"
  LEFT JOIN "plans" p ON p."id" = s."plan_id"
  CROSS JOIN LATERAL (
    SELECT COUNT(*) FILTER (WHERE u."isActive")::int AS "active", COUNT(*)::int AS "total",
      MAX(u."lastLoginAt") AS "last_sign_in_at"
    FROM "users" u WHERE u."tenant_id" = o."id"
  ) people
  LEFT JOIN LATERAL (
    SELECT * FROM (
      SELECT concat_ws(' ', u."firstName", u."lastName") AS "name", u."email", true AS "joined", u."createdAt" AS "at"
      FROM "users" u
      JOIN "user_roles" ur ON ur."userId" = u."id"
      JOIN "roles" r ON r."id" = ur."roleId" AND r."slug" = '${SYSTEM_ROLES.OWNER}'
      WHERE u."tenant_id" = o."id"
      UNION ALL
      SELECT concat_ws(' ', i."firstName", i."lastName"), i."email", false, i."createdAt"
      FROM "invitations" i
      WHERE i."tenant_id" = o."id" AND i."acceptedAt" IS NULL AND people."total" = 0
    ) candidates ORDER BY "at" LIMIT 1
  ) owner ON true`;

const STATUS_SQL = {
  active: `o."suspended_at" IS NULL`,
  suspended: `o."suspended_at" IS NOT NULL`,
  not_joined: `people."total" = 0`,
} as const;

@Injectable()
export class PlatformService {
  private readonly logger = new Logger(PlatformService.name);

  constructor(
    private readonly db: DataSource,
    private readonly tenantContext: TenantContextService,
    private readonly auth: AuthService,
    private readonly users: UsersService,
    private readonly invitations: InvitationsService,
    private readonly billing: BillingService,
  ) {}

  async list(
    query: CompanyQueryPayload,
  ): Promise<PaginatedResult<CompanySummaryDto>> {
    const where = [query.status ? STATUS_SQL[query.status] : 'true'];
    const args: unknown[] = [];
    if (query.search) {
      args.push(likeContains(query.search));
      where.push(
        `(o."name" ILIKE $1 OR EXISTS (SELECT 1 FROM "users" u WHERE u."tenant_id" = o."id" AND u."email" ILIKE $1)` +
          ` OR owner."email" ILIKE $1)`,
      );
    }
    const filtered = `${COMPANY_ROWS} WHERE ${where.join(' AND ')}`;
    return this.tenantContext.runAsSystem(async () => {
      const [count] = await this.db.query<{ total: number }[]>(
        `SELECT COUNT(*)::int AS total FROM (${filtered}) c`,
        args,
      );
      const rows = await this.db.query<CompanyRow[]>(
        `${filtered} ORDER BY o."createdAt" DESC, o."id" LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
        [...args, query.limit, (query.page - 1) * query.limit],
      );
      const { total } = count;
      const totalPages = Math.ceil(total / query.limit);
      return {
        items: rows.map(toSummary),
        meta: {
          total,
          page: query.page,
          limit: query.limit,
          totalPages,
          hasNextPage: query.page < totalPages,
          hasPreviousPage: query.page > 1,
        },
      };
    });
  }

  async get(id: string): Promise<CompanyDetailDto> {
    return this.tenantContext.runAsSystem(async () => {
      const [row] = await this.db.query<CompanyRow[]>(
        `${COMPANY_ROWS} WHERE o."id" = $1`,
        [id],
      );
      if (!row) throw new NotFoundException('Company not found');
      const [users, plans, sub, history] = await Promise.all([
        this.db.getRepository(User).find({
          where: { tenantId: id },
          relations: { roles: true },
          order: { createdAt: 'ASC' },
        }),
        this.billing.listPlans(),
        this.db.getRepository(Subscription).findOneBy({ tenantId: id }),
        // Written by the audit interceptor under the admin's own company, so
        // the managed company never sees it in its activity log.
        this.db.query<
          {
            id: string;
            action: string;
            actorName: string | null;
            createdAt: Date;
            details: Record<string, unknown> | null;
          }[]
        >(
          `SELECT "id", "action", "actor_name" AS "actorName", "created_at" AS "createdAt", "after" AS "details" ` +
            `FROM "audit_logs" WHERE "subject_type" = 'PLATFORM' AND "subject_id" = $1 ` +
            `ORDER BY "created_at" DESC LIMIT 50`,
          [id],
        ),
      ]);
      return {
        ...toSummary(row),
        users: users.map((u): CompanyUserDto => ({
          id: u.id,
          name: u.fullName,
          email: u.email,
          roles: u.roles.map((role) => role.name),
          isActive: u.isActive,
          lastSignInAt: u.lastLoginAt?.toISOString() ?? null,
        })),
        plans,
        billingEnforced: this.billing.enforced,
        billingManagedByProvider: Boolean(
          sub && BillingService.managedByProvider(sub),
        ),
        history: history.map((h): CompanyEventDto => ({
          ...h,
          createdAt: h.createdAt.toISOString(),
        })),
      };
    });
  }

  async create(
    admin: AuthenticatedUser,
    input: CreateCompanyPayload,
  ): Promise<OwnerInviteDto> {
    return this.invite(admin, input, async (manager) =>
      this.auth.provisionOrganization(input, manager),
    );
  }

  /** For an invite that ran out, went astray or had the wrong address. */
  async inviteOwner(
    admin: AuthenticatedUser,
    id: string,
    input: OwnerInvitePayload,
  ): Promise<OwnerInviteDto> {
    return this.invite(admin, input, async (manager) => {
      const organization = await manager
        .getRepository(Organization)
        .findOneBy({ id });
      if (!organization) throw new NotFoundException('Company not found');
      if (organization.suspendedAt) {
        throw new BadRequestException('Reactivate the company first');
      }
      if (await manager.getRepository(User).existsBy({ tenantId: id })) {
        throw new BadRequestException(
          'Someone has already joined this company. Its owner invites the others.',
        );
      }
      const ownerRole = await manager
        .getRepository(Role)
        .findOneByOrFail({ tenantId: id, slug: SYSTEM_ROLES.OWNER });
      return { organization, ownerRole };
    });
  }

  private async invite(
    admin: AuthenticatedUser,
    owner: OwnerInvitePayload,
    company: (
      manager: EntityManager,
    ) => Promise<{ organization: Organization; ownerRole: Role }>,
  ): Promise<OwnerInviteDto> {
    return this.tenantContext.runAsSystem(async () => {
      if (await this.users.emailExists(owner.email)) {
        throw new BadRequestException(
          'An account with that email already exists',
        );
      }
      const { organization, invite } = await this.db.transaction(
        async (manager) => {
          const { organization, ownerRole } = await company(manager);
          const invite = await this.invitations.inviteFirstOwner(
            organization,
            ownerRole,
            admin,
            owner,
            manager,
          );
          return { organization, invite };
        },
      );
      // The company exists either way; the admin gets the link to pass on.
      let emailSent = this.invitations.mailIsLive;
      try {
        await invite.send();
      } catch (err) {
        emailSent = false;
        this.logger.warn(
          `Owner invite for ${organization.id} not emailed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return {
        id: organization.id,
        email: owner.email,
        acceptUrl: invite.acceptUrl,
        expiresAt: invite.expiresAt.toISOString(),
        emailSent,
      };
    });
  }

  async suspend(admin: AuthenticatedUser, id: string): Promise<void> {
    if (id === admin.organizationId) {
      throw new BadRequestException(
        'This is your own company. Suspending it would lock you out.',
      );
    }
    await this.setSuspended(id, true);
  }

  async reactivate(id: string): Promise<void> {
    await this.setSuspended(id, false);
  }

  private async setSuspended(id: string, suspended: boolean): Promise<void> {
    const orgs = this.db.getRepository(Organization);
    // Conditional, so a second click does not move the date or log it twice.
    const { affected } = await orgs.update(
      { id, suspendedAt: suspended ? IsNull() : Not(IsNull()) },
      { suspendedAt: suspended ? new Date() : null },
    );
    if (!affected) {
      if (!(await orgs.existsBy({ id }))) {
        throw new NotFoundException('Company not found');
      }
      throw new BadRequestException(
        suspended
          ? 'This company is already suspended'
          : 'This company is not suspended',
      );
    }
    this.billing.forgetRestriction(id);
  }

  async setSubscription(
    id: string,
    input: CompanySubscriptionPayload,
  ): Promise<void> {
    await this.tenantContext.runAsSystem(async () => {
      if (!(await this.db.getRepository(Organization).existsBy({ id }))) {
        throw new NotFoundException('Company not found');
      }
      await this.billing.setByHand(id, input);
    });
  }
}

function toSummary(row: CompanyRow): CompanySummaryDto {
  return {
    id: row.id,
    name: row.name,
    country: row.country,
    createdAt: row.created_at.toISOString(),
    suspendedAt: row.suspended_at?.toISOString() ?? null,
    owner: row.owner_email
      ? {
          name: row.owner_name ?? '',
          email: row.owner_email,
          joined: Boolean(row.owner_joined),
        }
      : null,
    activeUsers: row.active_users,
    lastSignInAt: row.last_sign_in_at?.toISOString() ?? null,
    billing: row.status
      ? {
          status: row.status,
          planName: row.plan_name,
          trialEndsAt: row.trial_ends_at?.toISOString() ?? null,
        }
      : null,
    aiCostUsd: row.ai_cost_usd,
  };
}
