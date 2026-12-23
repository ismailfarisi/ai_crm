import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository, type SelectQueryBuilder } from 'typeorm';
import { CrmEventBusService } from '@/common/events';
import {
  CONTACT_SOURCES,
  CONTACT_STATUSES,
  PERMISSIONS,
  type ContactDto,
  type ContactListDto,
  type ContactStatsDto,
  type ContactStatus,
  type ContactSource,
  type CreateContactInput,
  type UpdateContactInput,
} from '@saas/shared';
import type { AuthenticatedUser } from '@/common/types/authenticated-user';
import { likeContains } from '@/database/like.util';
import { Contact } from './entities/contact.entity';
import type { ContactQueryDto } from './dto/contact-query.dto';

/**
 * The columns a contact list may be sorted by, keyed by the API's `sortBy`.
 * `fullName` is first name then last name, the order the name is shown in.
 */
export const CONTACT_SORT_COLUMNS: Record<ContactQueryDto['sortBy'], string[]> = {
  createdAt: ['contact.createdAt'],
  updatedAt: ['contact.updatedAt'],
  fullName: ['contact.firstName', 'contact.lastName'],
  lastName: ['contact.lastName'],
  company: ['contact.company'],
  status: ['contact.status'],
  source: ['contact.source'],
};

@Injectable()
export class ContactsService {
  constructor(
    @InjectRepository(Contact) private readonly contacts: Repository<Contact>,
    @Optional() private readonly eventBus?: CrmEventBusService,
  ) {}

  async findOrCreateForChannel(
    organizationId: string,
    senderIdentifier: string,
    provider: string,
    /** The sender's name from the channel, used instead of the bare identifier. */
    senderName?: string,
    /** First and last name, when the channel gives them apart (Telegram). */
    nameParts?: { firstName: string; lastName?: string },
  ): Promise<Contact> {
    const cleanIdentifier = senderIdentifier.trim();
    const isEmail = cleanIdentifier.includes('@');
    const emailValue = isEmail ? cleanIdentifier.toLowerCase() : null;
    const lockIdentifier = emailValue ?? cleanIdentifier;
    // The name columns hold 80 characters.
    const name = senderName?.trim().slice(0, 80) || null;
    const first = nameParts?.firstName?.trim().slice(0, 80) || null;
    const last = first ? nameParts?.lastName?.trim().slice(0, 80) || '' : '';

    // No actor exists on an inbound webhook, so `scoped()` (which applies an
    // actor's ownership filter) does not apply; the tenant filter is explicit
    // on every clause instead.
    //
    // Check-then-insert would race when a provider delivers two messages
    // from a new sender at once, creating two contacts. A unique constraint
    // on email/phone is not an option — existing tenants legitimately hold
    // duplicates — so the find-or-create is serialised per (tenant,
    // identifier) with a transaction-scoped advisory lock and re-checked
    // inside it. The lock is released on commit/rollback.
    return this.contacts.manager.transaction(async (em) => {
      await em.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `contact-channel:${organizationId}:${lockIdentifier}`,
      ]);
      const repo = em.getRepository(Contact);

      const existing = await repo.findOne({
        where: isEmail
          ? [
              { tenantId: organizationId, email: emailValue! },
              { tenantId: organizationId, phone: cleanIdentifier },
            ]
          : [
              { tenantId: organizationId, phone: cleanIdentifier },
              { tenantId: organizationId, email: cleanIdentifier },
            ],
      });
      if (existing) {
        // A contact made before senders had names was called by its id
        // ("77001"). Give it the name the channel now sends; never touch one
        // somebody has named.
        const namedById =
          existing.firstName === cleanIdentifier && !existing.lastName;
        if ((first || name) && namedById) {
          existing.firstName = first ?? name!;
          existing.lastName = last;
          return repo.save(existing);
        }
        return existing;
      }

      return repo.save(
        repo.create({
          tenantId: organizationId,
          firstName: first || name || cleanIdentifier || 'Channel Contact',
          lastName: last,
          email: isEmail ? emailValue : null,
          phone: isEmail ? null : cleanIdentifier,
          source: (CONTACT_SOURCES as readonly string[]).includes(provider)
            ? (provider as ContactSource)
            : 'other',
        }),
      );
    });
  }

  async list(
    actor: AuthenticatedUser,
    query: ContactQueryDto,
  ): Promise<ContactListDto> {
    const qb = (await this.filtered(actor, query)).leftJoinAndSelect(
      'contact.owner',
      'owner',
    );

    // Mapped, never interpolated: the columns come from this list, not the
    // query string. Blanks go last whichever way the list is sorted.
    const [first, ...rest] = CONTACT_SORT_COLUMNS[query.sortBy];
    qb.orderBy(first, query.sortOrder, 'NULLS LAST');
    for (const column of rest) qb.addOrderBy(column, query.sortOrder, 'NULLS LAST');
    const [items, total] = await qb
      .addOrderBy('contact.id', 'ASC') // stable paging when sort keys tie
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();

    const totalPages = Math.max(1, Math.ceil(total / query.limit));

    // Counted over every contact the filters match, not this page: a board
    // column that said "3 contacts" while holding 40 would be wrong.
    const counted = await (
      await this.filtered(actor, query)
    )
      .select('contact.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .groupBy('contact.status')
      .getRawMany<{ status: ContactStatus; count: string }>();
    const statusCounts = Object.fromEntries(
      CONTACT_STATUSES.map((status) => [status, 0]),
    ) as Record<ContactStatus, number>;
    for (const row of counted) statusCounts[row.status] = Number(row.count);

    return {
      statusCounts,
      items: items.map((contact) => this.toDto(contact)),
      meta: {
        total,
        page: query.page,
        limit: query.limit,
        totalPages,
        hasNextPage: query.page < totalPages,
        hasPreviousPage: query.page > 1,
      },
    };
  }

  async findOne(actor: AuthenticatedUser, id: string): Promise<ContactDto> {
    return this.toDto(await this.findEntity(actor, id));
  }

  async create(
    actor: AuthenticatedUser,
    input: CreateContactInput,
  ): Promise<ContactDto> {
    const parsed = input as Required<CreateContactInput>;

    // Without `contact:read_all` a user can only ever create contacts for
    // themselves — otherwise they could create one they immediately can't see.
    // Team leaders may also assign to a member of their own team.
    const ownerId = await this.assignableOwner(actor, parsed.ownerId);

    const contact = this.contacts.create({
      ...(parsed as object),
      tenantId: actor.organizationId,
      ownerId,
    } as Partial<Contact>);

    // The event is written in the same transaction as the contact, so it
    // commits with the change or not at all.
    const saved = await this.contacts.manager.transaction(async (em) => {
      const row = await em.getRepository(Contact).save(contact);
      await this.eventBus?.publish(
        {
          tenantId: actor.organizationId,
          eventType: 'record.created',
          entityType: 'core',
          entityName: 'contact',
          entityId: row.id,
          actorUserId: actor.id,
          timestamp: new Date().toISOString(),
          snapshot: {
            before: null,
            after: row,
            changedFields: Object.keys(row ?? {}),
          },
        },
        { manager: em },
      );
      return row;
    });

    return this.findOne(actor, saved.id);
  }

  async update(
    actor: AuthenticatedUser,
    id: string,
    input: UpdateContactInput,
  ): Promise<ContactDto> {
    const contact = await this.findEntity(actor, id);
    const beforeSnapshot = { ...contact };

    if (input.ownerId !== undefined) {
      if (this.canSeeEverything(actor)) {
        // Org-wide readers may reassign to anyone, including unassigning.
      } else if (this.canSeeTeam(actor)) {
        const memberIds = await this.teamMemberIds(actor);
        const targetIsTeam =
          input.ownerId === null || memberIds.includes(input.ownerId);
        if (!targetIsTeam) {
          throw new ForbiddenException(
            'You cannot reassign contacts outside your team',
          );
        }
      } else if (input.ownerId !== actor.id) {
        throw new ForbiddenException('You cannot reassign contacts');
      }
    }

    Object.assign(contact, input);
    await this.contacts.manager.transaction(async (em) => {
      const saved = await em.getRepository(Contact).save(contact);
      if (!this.eventBus) return;
      const afterSnapshot = { ...saved };
      await this.eventBus.publish(
        {
          tenantId: actor.organizationId,
          eventType: 'record.updated',
          entityType: 'core',
          entityName: 'contact',
          entityId: contact.id,
          actorUserId: actor.id,
          timestamp: new Date().toISOString(),
          snapshot: {
            before: beforeSnapshot,
            after: afterSnapshot,
            changedFields: this.eventBus.computeChangedFields(
              beforeSnapshot,
              afterSnapshot,
            ),
          },
        },
        { manager: em },
      );
    });

    return this.findOne(actor, contact.id);
  }

  async remove(actor: AuthenticatedUser, id: string): Promise<void> {
    const contact = await this.findEntity(actor, id);
    const beforeSnapshot = { ...contact };
    await this.contacts.manager.transaction(async (em) => {
      await em.getRepository(Contact).softRemove(contact);
      await this.eventBus?.publish(
        {
          tenantId: actor.organizationId,
          eventType: 'record.deleted',
          entityType: 'core',
          entityName: 'contact',
          entityId: id,
          actorUserId: actor.id,
          timestamp: new Date().toISOString(),
          snapshot: {
            before: beforeSnapshot,
            after: null,
            changedFields: Object.keys(beforeSnapshot),
          },
        },
        { manager: em },
      );
    });
  }

  /**
   * The contacts the list's filters match, scoped to the actor. Shared by the
   * page and by the per-status counts, so the two can never disagree.
   */
  private async filtered(
    actor: AuthenticatedUser,
    query: ContactQueryDto,
  ): Promise<SelectQueryBuilder<Contact>> {
    const qb = this.scoped(actor);

    if (query.search) {
      const term = likeContains(query.search.toLowerCase());
      qb.andWhere(
        new Brackets((w) => {
          w.where('LOWER(contact.firstName) LIKE :term', { term })
            .orWhere('LOWER(contact.lastName) LIKE :term', { term })
            .orWhere('LOWER(contact.email) LIKE :term', { term })
            .orWhere('LOWER(contact.company) LIKE :term', { term })
            .orWhere(
              "LOWER(contact.firstName || ' ' || contact.lastName) LIKE :term",
              { term },
            );
        }),
      );
    }

    if (query.status) {
      qb.andWhere('contact.status = :status', { status: query.status });
    }
    if (query.source) {
      qb.andWhere('contact.source = :source', { source: query.source });
    }
    if (query.ownerId) {
      // Only org-wide readers and team leaders can filter by another member.
      // A plain member's scope pins ownerId to themselves, so this filter is
      // a no-op for them — but we still constrain team leaders to their team.
      if (this.canSeeEverything(actor)) {
        qb.andWhere('contact.ownerId = :ownerId', { ownerId: query.ownerId });
      } else if (this.canSeeTeam(actor)) {
        const teamMemberIds = await this.teamMemberIds(actor);
        if (!teamMemberIds.includes(query.ownerId)) {
          // Not visible to this leader — same 404 as any foreign contact.
          qb.andWhere('1 = 0');
        } else {
          qb.andWhere('contact.ownerId = :ownerId', { ownerId: query.ownerId });
        }
      }
      // else: scope already pins ownerId = actor, so the filter is redundant.
    }
    return qb;
  }

  async stats(actor: AuthenticatedUser): Promise<ContactStatsDto> {
    const rows = await this.scoped(actor)
      .select('contact.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .groupBy('contact.status')
      .getRawMany<{ status: ContactStatus; count: string }>();

    const byStatus = Object.fromEntries(
      CONTACT_STATUSES.map((status) => [status, 0]),
    ) as Record<ContactStatus, number>;

    let total = 0;
    for (const row of rows) {
      const count = Number(row.count);
      byStatus[row.status] = count;
      total += count;
    }

    const weekAgo = new Date(Date.now() - 7 * 86_400_000);
    const monthAgo = new Date(Date.now() - 30 * 86_400_000);

    const [createdThisWeek, createdThisMonth] = await Promise.all([
      this.scoped(actor)
        .andWhere('contact.createdAt >= :since', { since: weekAgo })
        .getCount(),
      this.scoped(actor)
        .andWhere('contact.createdAt >= :since', { since: monthAgo })
        .getCount(),
    ]);

    return { total, byStatus, createdThisWeek, createdThisMonth };
  }

  /**
   * Every query starts here: tenant filter first, ownership filter second.
   *
   * - Org-wide readers (`contact:read_all`) see everything in the org.
   * - Team leaders (`contact:read_team`) see their own contacts plus those
   *   owned by members of their team.
   * - Everyone else sees only their own contacts.
   */
  scoped(actor: AuthenticatedUser): SelectQueryBuilder<Contact> {
    const qb = this.contacts
      .createQueryBuilder('contact')
      .where('contact.tenantId = :tenantId', {
        tenantId: actor.organizationId,
      });

    if (!this.canSeeEverything(actor)) {
      if (this.canSeeTeam(actor)) {
        qb.andWhere(
          new Brackets((w) => {
            w.where('contact.ownerId = :actorId', {
              actorId: actor.id,
            }).orWhere(
              'contact.ownerId IN (SELECT "id" FROM "users" WHERE "teamId" = :teamId)',
              { teamId: actor.teamId },
            );
          }),
        );
      } else {
        qb.andWhere('contact.ownerId = :actorId', { actorId: actor.id });
      }
    }

    return qb;
  }

  /**
   * The owner a new contact gets: the one asked for when the actor may assign
   * to them, otherwise the actor. Shared with the spreadsheet import.
   */
  async assignableOwner(
    actor: AuthenticatedUser,
    requestedId: string | null | undefined,
  ): Promise<string> {
    if (!requestedId) return actor.id;
    if (this.canSeeEverything(actor)) return requestedId;
    if (this.canSeeTeam(actor)) {
      const memberIds = await this.teamMemberIds(actor);
      if (memberIds.includes(requestedId)) return requestedId;
    }
    return actor.id;
  }

  private canSeeEverything(actor: AuthenticatedUser): boolean {
    return actor.permissions.includes(PERMISSIONS.CONTACT_READ_ALL);
  }

  private canSeeTeam(actor: AuthenticatedUser): boolean {
    return (
      !this.canSeeEverything(actor) &&
      actor.permissions.includes(PERMISSIONS.CONTACT_READ_TEAM) &&
      actor.teamId !== null
    );
  }

  /**
   * Ids of everyone in the actor's team, including the actor themselves. Used
   * to build the team scope and to validate owner reassignment targets.
   */
  private async teamMemberIds(actor: AuthenticatedUser): Promise<string[]> {
    if (actor.teamId === null) return [actor.id];
    const rows = await this.contacts.manager
      .createQueryBuilder()
      .select('id')
      .from('users', 'user')
      .where('user.teamId = :teamId', { teamId: actor.teamId })
      .getRawMany<{ id: string }>();
    return rows.map((row) => row.id);
  }

  private async findEntity(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<Contact> {
    const contact = await this.scoped(actor)
      .leftJoinAndSelect('contact.owner', 'owner')
      .andWhere('contact.id = :id', { id })
      .getOne();

    if (!contact) {
      // Deliberately the same 404 whether it doesn't exist or isn't visible to
      // this user — no probing for other reps' contacts.
      throw new NotFoundException('Contact not found');
    }
    return contact;
  }

  toDto(contact: Contact): ContactDto {
    return {
      id: contact.id,
      firstName: contact.firstName,
      lastName: contact.lastName,
      fullName: `${contact.firstName} ${contact.lastName}`.trim(),
      email: contact.email,
      phone: contact.phone,
      company: contact.company,
      jobTitle: contact.jobTitle,
      status: contact.status,
      source: contact.source,
      notes: contact.notes,
      owner: contact.owner
        ? {
            id: contact.owner.id,
            firstName: contact.owner.firstName,
            lastName: contact.owner.lastName,
            fullName:
              `${contact.owner.firstName} ${contact.owner.lastName}`.trim(),
            email: contact.owner.email,
          }
        : null,
      createdAt: contact.createdAt.toISOString(),
      updatedAt: contact.updatedAt.toISOString(),
    };
  }
}
