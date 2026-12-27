import type { Permission } from '../rbac/permissions';
import type { LegalIdType } from '../einvoicing/pint-ae';
import type { Emirate, VatStatus } from '../tax/uae';
import type { ContactSource, ContactStatus } from '../schemas/contact';
import type { DocumentLanguage } from '../templates/document-language';

export interface PaginatedResult<T> {
  items: T[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}

export interface ApiErrorBody {
  statusCode: number;
  message: string;
  error?: string;
  /** Field-level errors keyed by dotted path, produced by the zod pipe. */
  details?: Record<string, string[]>;
}

export interface OrganizationDto {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
}

export interface RoleSummaryDto {
  id: string;
  name: string;
  slug: string;
  isSystem: boolean;
  level: number;
}

export interface RoleDto extends RoleSummaryDto {
  description: string;
  permissions: Permission[];
  userCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface UserDto {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  fullName: string;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  roles: RoleSummaryDto[];
  /** The team this member belongs to, or null when unassigned. */
  teamId: string | null;
  /** Direct reporting line: this member's manager, or null. */
  managerId: string | null;
}

export interface TeamDto {
  id: string;
  name: string;
  lead: ContactOwnerDto | null;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

/** What `GET /auth/me` returns — the whole session in one payload. */
export interface SessionDto {
  user: UserDto;
  organization: OrganizationDto;
  /** Flattened union of every permission across the user's roles. */
  permissions: Permission[];
  /** Runs Kerf itself and may open /admin. Not a role: see `platform_admins`. */
  isPlatformAdmin: boolean;
}

export interface ContactOwnerDto {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string;
}

export interface ContactDto {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  jobTitle: string | null;
  status: ContactStatus;
  source: ContactSource;
  notes: string | null;
  owner: ContactOwnerDto | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * A page of contacts, with how many of *all* the matching contacts (not just
 * this page) sit in each status — what the board's column headers count.
 */
export interface ContactListDto extends PaginatedResult<ContactDto> {
  statusCounts: Record<ContactStatus, number>;
}

export interface ContactStatsDto {
  total: number;
  byStatus: Record<ContactStatus, number>;
  createdThisWeek: number;
  createdThisMonth: number;
}

export interface CustomerDto {
  id: string;
  companyName: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  /** Arabic company name and address, printed on Arabic and bilingual documents. */
  companyNameAr: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  postalCode: string | null;
  addressAr: string | null;
  country: string | null;
  taxId: string | null;
  emirate: Emirate | null;
  vatStatus: VatStatus;
  /** What the customer is registered as, and who says so; for UAE e-invoices. */
  legalIdType: LegalIdType | null;
  legalId: string | null;
  legalIdAuthority: string | null;
  currency: string | null;
  paymentTermsDays: number | null;
  /** Null: documents use the template's language. */
  documentLanguage: DocumentLanguage | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A pending invite to join an organization. Created by an admin, accepted by the invitee. */
export interface InvitationDto {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  roleIds: string[];
  /** The team the invitee joins on acceptance, if one was chosen. */
  teamId: string | null;
  expiresAt: string;
  createdAt: string;
}

/**
 * A re-sent invitation, with the link the email carries.
 *
 * Returned only from the resend route, and only to someone who holds
 * `user:create` — who can invite whoever they like anyway. It exists because
 * the email is the single point of failure in the invite flow: a misconfigured
 * provider or a spam filter left the owner with nothing to do but cancel and
 * hope. The link is never included in the pending-invitation list, which is
 * read far more widely.
 */
export interface ResentInvitationDto extends InvitationDto {
  acceptUrl: string;
}
