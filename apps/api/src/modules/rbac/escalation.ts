import { ForbiddenException } from '@nestjs/common';
import type { Permission } from '@saas/shared';
import type { Role } from './entities/role.entity';

/** The subset of the authenticated user that role administration needs. */
export interface RbacActor {
  id: string;
  level: number;
  permissions: Permission[];
  isOwner: boolean;
}

/**
 * You cannot hand out access you do not have yourself. Without this, an admin
 * could mint a custom role holding `org:manage_billing` and assign it to
 * themselves.
 *
 * This checks against the actor's OWN effective permissions — the set the auth
 * guard already resolved for this request. Deriving it from their role level
 * instead would be wrong: "every role at or above level N" sweeps in the more
 * powerful roles the actor does not hold, including the owner's wildcard.
 */
export function assertActorCanGrant(
  actor: RbacActor,
  requested: Permission[],
): void {
  if (actor.isOwner) return;

  const held = new Set(actor.permissions);
  const escalation = requested.filter((permission) => !held.has(permission));

  if (escalation.length) {
    throw new ForbiddenException(
      `You cannot grant permissions you do not hold: ${escalation.join(', ')}`,
    );
  }
}

/**
 * May this actor give someone these roles (by invite or by assignment)?
 *
 * Two rules, both needed:
 * - the role must sit below the actor's level (system roles are ordered);
 * - a custom role's permissions must all be ones the actor holds. Custom roles
 *   all sit at `CUSTOM_ROLE_LEVEL`, below every system role, so the level rule
 *   alone would let an admin hand out a custom role carrying permissions they
 *   do not have (`org:manage_billing`, say).
 *
 * System roles are not put through the permission rule: their sets are fixed in
 * code or edited only by someone above them, and are not strict supersets of
 * each other (an admin has `contact:read_all`, not the manager's
 * `contact:read_team`), so the rule would stop an admin inviting a manager.
 *
 * The roles must be loaded with their permissions.
 */
export function assertActorCanAssignRoles(
  actor: RbacActor,
  roles: Role[],
): void {
  if (actor.isOwner) return;

  const tooPowerful = roles.filter(
    (role) => role.grantsAllPermissions || role.level <= actor.level,
  );
  if (tooPowerful.length) {
    throw new ForbiddenException(
      `You cannot assign these roles: ${tooPowerful.map((r) => r.name).join(', ')}`,
    );
  }

  assertActorCanGrant(actor, customRolePermissions(roles));
}

/**
 * May this actor change a member who holds these roles (roles, team, status)?
 * The member must sit below the actor's level, and — for the same reason as
 * above — hold no custom-role permission the actor lacks. Without the second
 * rule someone holding only a custom role (level 100) could be edited or
 * deactivated by a member-level actor whatever that role allows.
 *
 * The roles must be loaded with their permissions.
 */
export function assertActorOutranks(
  actor: RbacActor,
  targetRoles: Role[],
): void {
  const targetLevel = targetRoles.length
    ? Math.min(...targetRoles.map((r) => r.level))
    : Number.MAX_SAFE_INTEGER;
  if (
    targetLevel <= actor.level ||
    (!actor.isOwner && targetRoles.some((r) => r.grantsAllPermissions))
  ) {
    throw new ForbiddenException(
      'You cannot modify a user at or above your own level',
    );
  }
  if (actor.isOwner) return;

  const held = new Set(actor.permissions);
  const beyond = customRolePermissions(targetRoles).filter(
    (permission) => !held.has(permission),
  );
  if (beyond.length) {
    throw new ForbiddenException(
      `You cannot modify a user who holds permissions you do not: ${beyond.join(', ')}`,
    );
  }
}

function customRolePermissions(roles: Role[]): Permission[] {
  const keys = new Set<Permission>();
  for (const role of roles) {
    if (role.isSystem) continue;
    if (!role.permissions) {
      // Treating unloaded permissions as "none" would wave every role through.
      throw new Error(`Role ${role.id} was loaded without its permissions`);
    }
    for (const permission of role.permissions) {
      keys.add(permission.key as Permission);
    }
  }
  return [...keys];
}
