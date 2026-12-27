import { z } from 'zod';
import type { PlanDto, SubscriptionStatus } from '../billing/subscriptions';
import { registerSchema } from '../schemas/auth';

/**
 * The platform admin area: the people running Kerf managing the companies
 * that use it. Being a platform admin is not a role or a permission inside a
 * company, so no company owner can ever hand it out; see `platform_admins`.
 */

export const COMPANY_STATUS_FILTERS = ['active', 'suspended', 'not_joined'] as const;
export type CompanyStatusFilter = (typeof COMPANY_STATUS_FILTERS)[number];

export interface CompanySummaryDto {
  id: string;
  name: string;
  country: string | null;
  createdAt: string;
  suspendedAt: string | null;
  /** The first owner, or whoever was invited to be; null when neither exists. */
  owner: { name: string; email: string; joined: boolean } | null;
  activeUsers: number;
  /** The last time anyone in the company signed in. */
  lastSignInAt: string | null;
  billing: {
    status: SubscriptionStatus;
    planName: string | null;
    trialEndsAt: string | null;
  } | null;
  /** This calendar month (UTC), estimated from token counts. */
  aiCostUsd: number;
}

export interface CompanyUserDto {
  id: string;
  name: string;
  email: string;
  roles: string[];
  isActive: boolean;
  lastSignInAt: string | null;
}

export interface CompanyEventDto {
  id: string;
  /** `platform.suspend`, `platform.subscription`, … */
  action: string;
  actorName: string | null;
  createdAt: string;
  /** What was asked for, e.g. the reason or the plan. */
  details: Record<string, unknown> | null;
}

export interface CompanyDetailDto extends CompanySummaryDto {
  users: CompanyUserDto[];
  plans: PlanDto[];
  /** False while BILLING_ENFORCE is off: an ended trial then stops nothing. */
  billingEnforced: boolean;
  /** The payment provider runs this subscription, so it cannot be set by hand. */
  billingManagedByProvider: boolean;
  /** What platform admins did to this company, newest first. */
  history: CompanyEventDto[];
}

export interface OwnerInviteDto {
  /** The company's, named `id` so the audit row is filed under it. */
  id: string;
  email: string;
  /** Shown once, to pass on by hand; only its hash is stored. */
  acceptUrl: string;
  expiresAt: string;
  /** False when mail is not set up or sending failed. */
  emailSent: boolean;
}

export const companyQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.enum(COMPANY_STATUS_FILTERS).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const createCompanySchema = registerSchema.omit({ password: true });

export const ownerInviteSchema = createCompanySchema.pick({
  firstName: true,
  lastName: true,
  email: true,
});

export const suspendCompanySchema = z.object({
  /** Kept in the platform admins' own history; the company never sees it. */
  reason: z.string().trim().min(1, 'Say why').max(300),
});

export const companySubscriptionSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('TRIALING'),
    /** The last day of the trial, on the business's calendar. */
    trialLastDay: z.iso.date('Pick a day'),
  }),
  z.object({
    status: z.literal('ACTIVE'),
    planCode: z.string().trim().min(1, 'Pick a plan').max(40),
  }),
]);

export type CompanyQueryInput = z.input<typeof companyQuerySchema>;
export type CompanyQueryPayload = z.output<typeof companyQuerySchema>;
export type CreateCompanyPayload = z.output<typeof createCompanySchema>;
export type OwnerInvitePayload = z.output<typeof ownerInviteSchema>;
export type SuspendCompanyPayload = z.output<typeof suspendCompanySchema>;
export type CompanySubscriptionPayload = z.output<typeof companySubscriptionSchema>;
