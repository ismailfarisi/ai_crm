import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { ChannelProviderType } from './channel-config.entity';

export type JobFollowUpStatus =
  /** Waiting for `askAt`. */
  | 'PLANNED'
  /** Sent to `userId`, waiting for the reply. */
  | 'ASKED'
  | 'ANSWERED'
  | 'NO_REPLY'
  /** Never asked: the board answered it, the job ended, or it was only a look-again date. */
  | 'SKIPPED';

export type JobHealth = 'ON_TRACK' | 'AT_RISK' | 'BLOCKED' | 'DONE' | 'UNKNOWN';

/**
 * One question the AI decided to ask staff about a job, and what came back.
 * A job has at most one open row (PLANNED or ASKED); closing it is what makes
 * the next sweep plan again. Closed rows are the job's progress history.
 */
@Entity('job_follow_ups')
@Index('idx_job_follow_ups_job', ['tenantId', 'workOrderId', 'createdAt'])
@Index('uq_job_follow_ups_open', ['tenantId', 'workOrderId'], {
  unique: true,
  where: `"status" IN ('PLANNED', 'ASKED')`,
})
export class JobFollowUp {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'work_order_id', type: 'uuid' })
  workOrderId: string;

  @Column({ type: 'varchar', length: 12 })
  status: JobFollowUpStatus;

  @Column({ name: 'ask_at', type: 'timestamptz' })
  askAt: Date;

  /** Null when the AI only wants to look at the job again at `askAt`. */
  @Column({ type: 'text', nullable: true })
  question: string | null;

  /** Why the AI chose this moment, for people reading the plan. */
  @Column({ type: 'text', nullable: true })
  reason: string | null;

  /** A person wrote the question or picked its time, so the AI leaves it alone. */
  @Column({ type: 'boolean', default: false })
  edited: boolean;

  /** The job's state on the board when this was planned; see `boardState`. */
  @Column({ name: 'board_state', type: 'varchar', length: 64 })
  boardState: string;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  provider: ChannelProviderType | null;

  @Column({ name: 'asked_at', type: 'timestamptz', nullable: true })
  askedAt: Date | null;

  @Column({ type: 'text', nullable: true })
  reply: string | null;

  @Column({ name: 'answered_at', type: 'timestamptz', nullable: true })
  answeredAt: Date | null;

  @Column({ type: 'varchar', length: 12, nullable: true })
  health: JobHealth | null;

  @Column({ name: 'progress_pct', type: 'smallint', nullable: true })
  progressPct: number | null;

  @Column({ type: 'text', nullable: true })
  summary: string | null;

  /** YYYY-MM-DD, as the person said it. */
  @Column({ name: 'expected_finish', type: 'date', nullable: true })
  expectedFinish: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  model: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
