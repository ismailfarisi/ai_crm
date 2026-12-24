import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type ChaserSubject = 'QUOTE' | 'INVOICE';

export enum ChaserStatus {
  /** Being written; a row left here was dropped by a crash. */
  DRAFTING = 'DRAFTING',
  /** Written and waiting for a person's YES. */
  DRAFTED = 'DRAFTED',
  /** Being sent right now. */
  SENDING = 'SENDING',
  SENT = 'SENT',
  /** Not sent: the customer replied, paid or accepted, or a later one replaced it. */
  STOPPED = 'STOPPED',
}

/**
 * A follow-up the AI drafted for an open quote or an overdue invoice. One row
 * per subject and step, so the same reminder is never drafted twice; each
 * step is firmer than the one before. Nothing is sent without a person's YES.
 */
@Entity('ai_chasers')
@Index(
  'uq_ai_chasers_subject_stage',
  ['tenantId', 'subjectType', 'subjectId', 'stage'],
  { unique: true },
)
export class AiChaser {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'subject_type', type: 'varchar', length: 20 })
  subjectType: ChaserSubject;

  @Column({ name: 'subject_id', type: 'uuid' })
  subjectId: string;

  /** 1 is a friendly nudge, 2 firmer, 3 the last one. */
  @Column({ type: 'smallint' })
  stage: number;

  @Column({ type: 'varchar', length: 20 })
  status: ChaserStatus;

  @Column({ name: 'to_email', type: 'varchar', length: 255 })
  toEmail: string;

  @Column({ type: 'varchar', length: 300, nullable: true })
  subject: string | null;

  @Column({ type: 'text', nullable: true })
  body: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  model: string | null;

  /** Why it was stopped, when it was. */
  @Column({ type: 'varchar', length: 300, nullable: true })
  reason: string | null;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt: Date | null;

  @Column({ name: 'sent_by', type: 'uuid', nullable: true })
  sentBy: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
