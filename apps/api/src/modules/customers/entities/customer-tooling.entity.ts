import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * A reusable tool (cutting die, foil block, print plate) a customer has paid
 * for on an accepted quote. Their next quote is costed with it as already
 * owned, so a repeat order does not charge it again.
 *
 * Written when a quote is accepted; the first quote that charged it is kept.
 * Foreign keys live in the migration.
 */
@Entity('customer_tooling')
@Index(
  'uq_customer_tooling_customer_tool',
  ['tenantId', 'customerId', 'toolingId'],
  { unique: true },
)
export class CustomerTooling {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId: string;

  @Column({ name: 'tooling_id', type: 'uuid' })
  toolingId: string;

  /** The accepted quote that charged it; null if that quote was deleted. */
  @Column({ name: 'quote_id', type: 'uuid', nullable: true })
  quoteId: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
