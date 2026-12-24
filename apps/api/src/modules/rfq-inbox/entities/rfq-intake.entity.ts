import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/** What became of one inbound email thread the inbox reader looked at. */
export enum RfqIntakeStatus {
  /** Being read right now; a row stuck here past a few minutes is retried. */
  PENDING = 'PENDING',
  /** A draft quote was made from it. */
  DRAFTED = 'DRAFTED',
  /** A customer's purchase order, read and checked against its quote. */
  PO_CHECKED = 'PO_CHECKED',
  /** Not a request for a quote. */
  NOT_RFQ = 'NOT_RFQ',
  /** It asked for a quote but no item could be read from it. */
  NO_ITEMS = 'NO_ITEMS',
  /** Left alone: the switch is off or AI is not set up. */
  SKIPPED = 'SKIPPED',
  /** Reading or drafting failed for good. */
  FAILED = 'FAILED',
}

/**
 * One row per inbound email thread the RFQ inbox reader has handled, so each
 * thread is read once. Unique on (tenant, thread): two replicas running the
 * same sweep cannot both draft a quote for it.
 */
@Entity('rfq_intakes')
@Index('uq_rfq_intakes_tenant_thread', ['tenantId', 'emailThreadId'], {
  unique: true,
})
export class RfqIntake {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'email_thread_id', type: 'uuid' })
  emailThreadId: string;

  /** The message that was read: the first one from outside the shop. */
  @Column({ name: 'email_message_id', type: 'uuid' })
  emailMessageId: string;

  @Column({ type: 'varchar', length: 20 })
  status: RfqIntakeStatus;

  @Column({ name: 'quote_id', type: 'uuid', nullable: true })
  quoteId: string | null;

  /** Why it ended where it did, for the person looking into it. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  reason: string | null;

  /** The model that read it. */
  @Column({ type: 'varchar', length: 120, nullable: true })
  model: string | null;

  @Column({ type: 'integer', default: 1 })
  attempts: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
