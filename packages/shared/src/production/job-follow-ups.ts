import { z } from 'zod';
import { businessTime } from '../platform/work-week';

/** One question the AI asks staff about a job, as the Follow-ups page shows it. */
export interface JobFollowUpDto {
  id: string;
  workOrderId: string;
  woNumber: string;
  description: string;
  dueDate: string | null;
  status: 'PLANNED' | 'ASKED' | 'ANSWERED' | 'NO_REPLY';
  /** Null while planned: the AI only looks at the job again at `askAt`. */
  question: string | null;
  askAt: string;
  /** Why the AI chose this moment. */
  reason: string | null;
  /** A person wrote or changed it, so the AI leaves it alone. */
  edited: boolean;
  /** Who has the job, while planned; who was asked, afterwards. */
  person: string | null;
  askedAt: string | null;
  health: 'ON_TRACK' | 'AT_RISK' | 'BLOCKED' | 'DONE' | 'UNKNOWN' | null;
  summary: string | null;
  answeredAt: string | null;
  /** YYYY-MM-DD, when Kerf expects the job to finish after its due date. */
  likelyFinish: string | null;
}

export interface JobFollowUpsDto {
  /** Whether follow-ups are switched on for any chat channel. */
  enabled: boolean;
  open: JobFollowUpDto[];
  /** Answered or left unanswered in the past week, newest first. */
  recent: JobFollowUpDto[];
}

export const editJobFollowUpSchema = z
  .object({
    question: z.string().trim().min(1, 'Write a question').max(400),
    /** Where the business is. */
    day: z.iso.date('Pick a day'),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Pick a time'),
  })
  .transform(({ question, day, time }) => ({ question, askAt: businessTime(day, time) }));

export type EditJobFollowUpInput = z.input<typeof editJobFollowUpSchema>;
export type EditJobFollowUpPayload = z.output<typeof editJobFollowUpSchema>;
