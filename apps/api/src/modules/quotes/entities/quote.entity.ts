import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { BillingStage, QuoteLineItem } from '@saas/shared';
import { numericTransformer } from '../../finance/entities/finance-account.entity';

export enum QuoteCreatedBy {
  AI = 'AI',
  HUMAN = 'HUMAN',
}

export enum QuoteStatus {
  DRAFT = 'DRAFT',
  AWAITING_APPROVAL = 'AWAITING_APPROVAL',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

@Entity('quotes')
@Index('idx_quotes_order_retry', ['orderRetryAt'], {
  where: '"order_retry_at" IS NOT NULL',
})
@Index('idx_quotes_tenant_id', ['tenantId'])
// Revisions carry their own `-R<n>` suffix, so they never share a number.
@Index('uq_quotes_tenant_number', ['tenantId', 'quoteNumber'], {
  unique: true,
})
@Index('idx_quotes_parent', ['parentQuoteId'])
@Index('uq_quotes_acceptance_token', ['acceptanceTokenHash'], {
  unique: true,
  where: '"acceptance_token_hash" IS NOT NULL',
})
export class Quote {
  @Column({ name: 'last_sent_at', type: 'timestamptz', nullable: true })
  lastSentAt?: Date | null;

  @Column({
    name: 'ai_corrections',
    type: 'jsonb',
    nullable: true,
    select: false,
  })
  aiCorrections?: unknown;

  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'quote_number', type: 'varchar', length: 60, nullable: true })
  quoteNumber: string | null;

  @Column({ name: 'customer_id', type: 'uuid', nullable: true })
  customerId: string | null;

  @Column({
    name: 'customer_name',
    type: 'varchar',
    length: 255,
    default: 'General Customer',
  })
  customerName: string;

  @Column({
    name: 'customer_email',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  customerEmail: string | null;

  @Column({
    type: 'enum',
    enum: QuoteCreatedBy,
    enumName: 'quotes_created_by_enum',
    default: QuoteCreatedBy.HUMAN,
  })
  createdBy: QuoteCreatedBy;

  @Column({
    type: 'enum',
    enum: QuoteStatus,
    enumName: 'quotes_status_enum',
    default: QuoteStatus.DRAFT,
  })
  status: QuoteStatus;

  @Column({ type: 'varchar' })
  title: string;

  @Column({ name: 'valid_until', type: 'timestamptz', nullable: true })
  validUntil: Date | null;

  @Column({
    name: 'payment_terms',
    type: 'varchar',
    length: 50,
    default: 'immediate',
  })
  paymentTerms: string;

  /** How long the goods take, as the customer reads it. */
  @Column({ name: 'lead_time', type: 'varchar', length: 120, nullable: true })
  leadTime: string | null;

  @Column({ type: 'char', length: 3, default: 'USD' })
  currency: string;

  @Column({ type: 'text', nullable: true })
  prompt: string | null;

  @Column({ type: 'jsonb', default: [] })
  items: QuoteLineItem[];

  @Column({
    name: 'subtotal_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: numericTransformer,
  })
  subtotalAmount: number;

  @Column({
    name: 'discount_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: numericTransformer,
  })
  discountAmount: number;

  @Column({
    name: 'tax_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: numericTransformer,
  })
  taxAmount: number;

  @Column({
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: numericTransformer,
  })
  totalAmount: number;

  @Column({ name: 'terms_and_conditions', type: 'text', nullable: true })
  termsAndConditions: string | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  /**
   * For the person who checks an AI draft: rule flags, prices below past
   * quotes, cheaper builds. Never printed, and hidden without cost rights.
   */
  @Column({ name: 'review_notes', type: 'text', nullable: true })
  reviewNotes: string | null;

  @Column({ name: 'workflow_id', type: 'varchar', nullable: true })
  workflowId: string | null;

  /** Null means the default: everything, invoiced when the customer accepts. */
  @Column({ name: 'billing_schedule', type: 'jsonb', nullable: true })
  billingSchedule: BillingStage[] | null;

  /**
   * SHA-256 of the customer's acceptance link token. The token itself is
   * never stored: anyone who can read this table must not be able to accept
   * a quote on a customer's behalf.
   */
  @Column({
    name: 'acceptance_token_hash',
    type: 'varchar',
    length: 64,
    nullable: true,
    select: false,
  })
  acceptanceTokenHash: string | null;

  @Column({
    name: 'acceptance_expires_at',
    type: 'timestamptz',
    nullable: true,
  })
  acceptanceExpiresAt: Date | null;

  @Column({ name: 'accepted_at', type: 'timestamptz', nullable: true })
  acceptedAt: Date | null;

  @Column({ name: 'order_retry_at', type: 'timestamptz', nullable: true })
  orderRetryAt: Date | null;

  @Column({ name: 'order_retry_count', type: 'integer', default: 0 })
  orderRetryCount: number;

  @Column({
    name: 'accepted_by_name',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  acceptedByName: string | null;

  @Column({ name: 'accepted_ip', type: 'varchar', length: 64, nullable: true })
  acceptedIp: string | null;

  @Column({ type: 'int', default: 1 })
  version: number;

  @Column({ name: 'parent_quote_id', type: 'uuid', nullable: true })
  parentQuoteId: string | null;

  /** Set when a revision replaced this quote. A superseded quote cannot be accepted or approved. */
  @Column({ name: 'superseded_at', type: 'timestamptz', nullable: true })
  supersededAt: Date | null;

  /**
   * Accepting waits for the latest proof to be approved. Null follows the
   * organisation's default; sending the link settles it.
   */
  @Column({ name: 'proof_required', type: 'boolean', nullable: true })
  proofRequired: boolean | null;

  /** The customer's last word short of accepting. Cleared when the link is sent again. */
  @Column({
    name: 'customer_response',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  customerResponse: 'DECLINED' | 'CHANGES_REQUESTED' | null;

  @Column({ name: 'customer_response_note', type: 'text', nullable: true })
  customerResponseNote: string | null;

  @Column({
    name: 'customer_responded_at',
    type: 'timestamptz',
    nullable: true,
  })
  customerRespondedAt: Date | null;

  @Column({
    name: 'customer_responded_by_name',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  customerRespondedByName: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
