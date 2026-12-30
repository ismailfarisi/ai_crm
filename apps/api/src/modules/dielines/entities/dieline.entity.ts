import { Column, Entity, Index } from 'typeorm';
import type {
  DielineCostSetup,
  DielineDrawing,
  DielineSource,
  DielineSpec,
  DielineStatus,
  DielineStyle,
} from '@saas/shared';
import { TenantBaseEntity } from '@/common/entities/base.entity';

/**
 * A box described well enough to draw. The description (`spec`) is the record;
 * the drawing is worked out from it whenever it is opened, until somebody
 * approves it. Then the drawing itself is kept, so a later version of the
 * drawing code can never change what was signed off.
 */
@Entity('dielines')
@Index('uq_dielines_tenant_number', ['tenantId', 'number'], { unique: true })
@Index('idx_dielines_tenant_updated', ['tenantId', 'updatedAt'])
@Index('idx_dielines_quote', ['quoteId'])
export class Dieline extends TenantBaseEntity {
  @Column({ type: 'varchar', length: 60 })
  number: string;

  @Column({ type: 'varchar', length: 120 })
  title: string;

  @Column({ type: 'varchar', length: 30 })
  style: DielineStyle;

  /** CHECK in the migration. */
  @Column({ type: 'varchar', length: 20, default: 'DRAFT' })
  status: DielineStatus;

  /** CHECK in the migration. */
  @Column({ type: 'varchar', length: 20 })
  source: DielineSource;

  /** Goes up with every change. An approval is of one revision. */
  @Column({ type: 'integer', default: 1 })
  revision: number;

  @Column({ type: 'jsonb' })
  spec: DielineSpec;

  /** What it is cut from and what to allow, for costing. Not part of the drawing. */
  @Column({ name: 'cost_setup', type: 'jsonb', nullable: true })
  costSetup: DielineCostSetup | null;

  @Column({ name: 'size_label', type: 'varchar', length: 80, default: '' })
  sizeLabel: string;

  /** Whether every check passed when it was last saved. */
  @Column({ type: 'boolean', default: false })
  ready: boolean;

  /** What the customer wrote, when it was read from a request. */
  @Column({ type: 'text', nullable: true })
  request: string | null;

  /** What the request asked for that the description has no place for. */
  @Column({ name: 'not_covered', type: 'jsonb', default: [] })
  notCovered: string[];

  /** Sizes nobody wrote down, for a person to confirm. */
  @Column({ name: 'unconfirmed_sizes', type: 'jsonb', default: [] })
  unconfirmedSizes: string[];

  @Column({ name: 'quote_id', type: 'uuid', nullable: true })
  quoteId: string | null;

  /** The model that read the request, when one did. */
  @Column({ type: 'varchar', length: 120, nullable: true })
  model: string | null;

  /** Left out of ordinary reads and of the audit trail: it is large, and only exported. */
  @Column({
    name: 'approved_drawing',
    type: 'jsonb',
    nullable: true,
    select: false,
  })
  approvedDrawing?: DielineDrawing | null;

  @Column({ name: 'approved_by_id', type: 'uuid', nullable: true })
  approvedById: string | null;

  @Column({
    name: 'approved_by_name',
    type: 'varchar',
    length: 200,
    nullable: true,
  })
  approvedByName: string | null;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt: Date | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById: string | null;
}
