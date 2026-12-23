import { z } from 'zod';
import {
  CHANNEL_SKILLS,
  PERMISSIONS,
  type SkillOutcome,
  type SkillResolution,
} from '@saas/shared';
import { QuotesService } from '../../quotes/quotes.service';
import { InvoicesService } from '../../quotes/invoices.service';
import { QuoteStatus } from '../../quotes/entities/quote.entity';
import type { ChannelSkill, SkillContext } from './skill.types';

const QUOTE_NUMBER_PATTERN = /QT-\d{4}-\d+/i;

const slotSchema = z.object({
  action: z.enum(['APPROVE', 'APPROVE_AND_SEND', 'REJECT']).optional(),
  quoteNumber: z.string().optional(),
  customerName: z.string().optional(),
  /** Why, when rejecting. */
  reason: z.string().optional(),
});

export interface ResolvedQuoteApproval {
  quoteId: string;
  quoteNumber: string;
  customerName: string;
  totalAmount: number;
  currency: string;
  alsoSend: boolean;
  /** Reject rather than approve. Absent on approvals made before rejecting existed. */
  reject?: boolean;
  reason?: string | null;
}

const jsonSchema = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['APPROVE', 'APPROVE_AND_SEND', 'REJECT'],
      description:
        'REJECT if the message rejects or declines the quote; APPROVE_AND_SEND if it also asks to send or email the invoice to the customer; otherwise APPROVE.',
    },
    quoteNumber: {
      type: 'string',
      description: 'The quote number mentioned, e.g. "QT-2026-0004", if any.',
    },
    customerName: {
      type: 'string',
      description: 'The customer or company name mentioned, if any.',
    },
    reason: {
      type: 'string',
      description: 'When rejecting, the reason given, if any.',
    },
  },
  additionalProperties: false,
} as const;

/**
 * Approve an existing quote, optionally emailing the resulting invoice.
 *
 * This is the behaviour `ChannelCommandService` used to implement directly.
 * Moving it onto the registry unchanged is what demonstrates the abstraction
 * fits both shapes a skill can take — a lookup against existing records, and
 * the multi-turn construction that `purchase_order.create` needs.
 */
export class QuoteApproveSkill implements ChannelSkill<ResolvedQuoteApproval> {
  readonly name = CHANNEL_SKILLS.QUOTE_APPROVE;
  readonly description =
    'Approve a quote that is already in the system, so it can go to the customer (the order and invoice are raised when the customer accepts it), and optionally email the invoice if there already is one. Also rejects a quote waiting for approval. Use for messages approving, signing off, accepting or rejecting an existing quote.';
  readonly examples = [
    'approve <quote number>',
    'reject <quote number>: price too low',
    'approve the Acme quote and send it',
    'sign off the quote for Brightline',
    'yes approve QT-2026-0011 and email the invoice',
  ];
  readonly requiredPermissions = [PERMISSIONS.QUOTE_APPROVE];
  readonly jsonSchema = jsonSchema as unknown as Record<string, unknown>;
  readonly slotSchema = slotSchema;
  readonly promptVersion = 'quote-approve/1';

  constructor(
    private readonly quotes: QuotesService,
    private readonly invoices: InvoicesService,
  ) {}

  async resolve(
    slots: Record<string, unknown>,
    ctx: SkillContext,
  ): Promise<SkillResolution<ResolvedQuoteApproval>> {
    const parsed = slotSchema.safeParse(slots);
    if (!parsed.success) {
      return { kind: 'refused', reason: 'I could not make sense of that.' };
    }
    const intent = parsed.data;
    const reject = intent.action === 'REJECT';
    const alsoSend = intent.action === 'APPROVE_AND_SEND';
    const reason = reject ? intent.reason?.trim().slice(0, 500) || null : null;
    const verb = reject ? 'reject' : 'approve';

    // Sending an invoice is a second, separately-permissioned act. Checked
    // here rather than at execution so the user is told before being asked
    // to confirm something that would then fail.
    if (alsoSend && !ctx.permissions.includes(PERMISSIONS.INVOICE_MANAGE)) {
      return {
        kind: 'refused',
        reason: "You don't have permission to send invoices.",
      };
    }

    const all = await this.quotes.findAllQuotes(ctx.organizationId);
    const approvable = (status: QuoteStatus) =>
      status === QuoteStatus.DRAFT || status === QuoteStatus.AWAITING_APPROVAL;

    const numberMatch =
      QUOTE_NUMBER_PATTERN.exec(ctx.message) ??
      (intent.quoteNumber
        ? QUOTE_NUMBER_PATTERN.exec(intent.quoteNumber)
        : null);
    // An organisation can number its quotes its own way, so a number given
    // outright is also looked up as written.
    const wanted =
      numberMatch?.[0] ??
      (intent.quoteNumber?.trim() &&
      all.some(
        (q) =>
          q.quoteNumber?.toUpperCase() ===
          intent.quoteNumber!.trim().toUpperCase(),
      )
        ? intent.quoteNumber.trim()
        : null);

    if (wanted) {
      const found = all.find(
        (q) => q.quoteNumber?.toUpperCase() === wanted.toUpperCase(),
      );
      if (!found) {
        return {
          kind: 'refused',
          reason: "I couldn't find a quote with that number.",
        };
      }
      if (!approvable(found.status)) {
        return {
          kind: 'refused',
          reason: `Quote ${found.quoteNumber} is already ${found.status.toLowerCase()} — nothing to ${verb}.`,
        };
      }
      return {
        kind: 'resolved',
        value: this.toResolved(found, alsoSend, reject, reason),
      };
    }

    const customerName = intent.customerName?.toLowerCase();
    if (!customerName) {
      return {
        kind: 'question',
        question:
          'Which quote? Send its number as it appears on the quote, or the customer name.',
        slots,
      };
    }

    const candidates = all.filter(
      (q) =>
        approvable(q.status) &&
        q.customerName?.toLowerCase().includes(customerName),
    );
    if (candidates.length === 0) {
      return {
        kind: 'refused',
        reason: `I couldn't find an open quote for "${intent.customerName}".`,
      };
    }
    if (candidates.length > 1) {
      return {
        kind: 'question',
        question: `Found several open quotes: ${candidates
          .map((q) => `${q.quoteNumber} (${q.customerName})`)
          .join(', ')}. Which one?`,
        slots,
      };
    }
    return {
      kind: 'resolved',
      value: this.toResolved(candidates[0], alsoSend, reject, reason),
    };
  }

  private toResolved(
    quote: {
      id: string;
      quoteNumber: string | null;
      customerName: string;
      totalAmount: number;
      currency: string;
    },
    alsoSend: boolean,
    reject = false,
    reason: string | null = null,
  ): ResolvedQuoteApproval {
    return {
      ...(reject ? { reject: true, reason } : {}),
      quoteId: quote.id,
      quoteNumber: quote.quoteNumber ?? '(unnumbered)',
      customerName: quote.customerName,
      totalAmount: quote.totalAmount,
      currency: quote.currency,
      alsoSend,
    };
  }

  // The interface is async because other skills need to look things up to
  // build a preview; this one already has everything resolved.
  // eslint-disable-next-line @typescript-eslint/require-await
  async preview(resolved: ResolvedQuoteApproval): Promise<string> {
    if (resolved.reject) {
      const why = resolved.reason ? ` Reason: ${resolved.reason}.` : '';
      return (
        `Reject quote ${resolved.quoteNumber} for ${resolved.customerName} ` +
        `(${resolved.totalAmount} ${resolved.currency})?${why}\n\nReply YES to confirm or NO to cancel.`
      );
    }
    // The order and its invoice are raised when the customer accepts, not
    // on approval, so there is only an invoice to email if they already have.
    const sendClause = resolved.alsoSend
      ? ' If there is already an invoice it will be emailed to the customer.'
      : '';
    return (
      `Approve quote ${resolved.quoteNumber} for ${resolved.customerName} ` +
      `(${resolved.totalAmount} ${resolved.currency})? ` +
      `Its order and invoice are raised when the customer accepts it.${sendClause}\n\nReply YES to confirm or NO to cancel.`
    );
  }

  async execute(
    resolved: ResolvedQuoteApproval,
    ctx: SkillContext,
  ): Promise<SkillOutcome> {
    if (resolved.reject) {
      const rejected = await this.quotes.sendSignal(
        ctx.organizationId,
        resolved.quoteId,
        'REJECT',
        { reason: resolved.reason || 'Rejected from chat' },
        ctx.userId,
      );
      return {
        reply: `Rejected quote ${rejected.quoteNumber}.`,
        resultType: 'QUOTE',
        resultId: rejected.id,
      };
    }
    const quote = await this.quotes.sendSignal(
      ctx.organizationId,
      resolved.quoteId,
      'APPROVE',
      undefined,
      // The person confirming is the approver: the margin override is
      // checked against their own permissions, and they are on the record.
      ctx.userId,
    );
    const invoice = await this.invoices.findByQuoteId(
      ctx.organizationId,
      resolved.quoteId,
    );

    if (!invoice) {
      return {
        reply: `Approved quote ${quote.quoteNumber}. Its order and invoice are raised when the customer accepts it.`,
        resultType: 'QUOTE',
        resultId: quote.id,
      };
    }

    let sendNote = '';
    if (resolved.alsoSend) {
      try {
        await this.invoices.sendToCustomer(ctx.organizationId, invoice.id);
        sendNote = ', now emailed to the customer';
      } catch (err: unknown) {
        // The approval already happened and must not be reported as failed —
        // say precisely which half worked.
        const msg = err instanceof Error ? err.message : String(err);
        return {
          reply: `Quote ${quote.quoteNumber} approved. It already has invoice ${invoice.invoiceNumber}, but sending it failed: ${msg}`,
          resultType: 'INVOICE',
          resultId: invoice.id,
        };
      }
    }

    return {
      reply: `Approved quote ${quote.quoteNumber}. It already has invoice ${invoice.invoiceNumber} for ${invoice.amount} ${invoice.currency}${sendNote}.`,
      resultType: 'INVOICE',
      resultId: invoice.id,
    };
  }
}
