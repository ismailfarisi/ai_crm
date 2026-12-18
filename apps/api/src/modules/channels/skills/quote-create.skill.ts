import { z } from 'zod';
import {
  CHANNEL_SKILLS,
  PERMISSIONS,
  RFQ_ITEM_JSON_SCHEMA,
  rfqItemSpecSchema,
  type QuoteLineItem,
  type SkillOutcome,
  type SkillResolution,
} from '@saas/shared';
import { QuotesService } from '../../quotes/quotes.service';
import { ContactsService } from '../../contacts/contacts.service';
import type {
  RfqCostingService,
  RfqLineResult,
} from '../../catalog/rfq-costing.service';
import type { ChannelSkill, SkillContext } from './skill.types';

const slotSchema = z.object({
  customerQuery: z.string().optional(),
  title: z.string().optional(),
  currency: z.string().optional(),
  lines: z
    .array(
      z.object({
        itemQuery: z.string().optional(),
        qty: z.number().positive().optional(),
        unitPrice: z.number().nonnegative().optional(),
        // Checked line by line in resolve, so one odd field does not throw
        // away the whole extraction.
        packaging: z.unknown().optional(),
      }),
    )
    .optional(),
});

export interface ResolvedQuoteCreate {
  customerName: string;
  customerId?: string;
  customerEmail?: string;
  title: string;
  currency: string;
  lines: {
    description: string;
    quantity: number;
    unitPrice: number;
    subtotal: number;
    /** Set on lines the cost engine priced from a product template. */
    templateId?: string | null;
    templateVersion?: number | null;
    sku?: string | null;
    parameters?: QuoteLineItem['parameters'];
    uom?: string;
    unitCost?: number;
  }[];
  totalAmount: number;
  /** Shown in the preview: choices made for the customer, and cost notes. */
  notes?: string[];
  /** Whether the person asking may see cost and margin. */
  showCost?: boolean;
}

const jsonSchema = {
  type: 'object',
  properties: {
    customerQuery: {
      type: 'string',
      description:
        'The customer or company name being quoted FOR, e.g. "Acme Corp" or "John Doe". Omit if not mentioned in the message.',
    },
    title: {
      type: 'string',
      description: 'Short title or summary for the quote, e.g. "IT Equipment".',
    },
    currency: {
      type: 'string',
      description:
        '3-letter currency code if mentioned, e.g. "USD", "EUR". Defaults to USD.',
    },
    lines: {
      type: 'array',
      description: 'One entry per distinct item or service being quoted.',
      items: {
        type: 'object',
        properties: {
          itemQuery: {
            type: 'string',
            description:
              'The item or service description, e.g. "Laptop" or "Consulting". Copy the words used.',
          },
          qty: {
            type: 'number',
            description: 'Quantity as a number.',
          },
          unitPrice: {
            type: 'number',
            description:
              'Unit price as a number, only if the message states one. Never estimate it.',
          },
          packaging: {
            ...RFQ_ITEM_JSON_SCHEMA,
            type: ['object', 'null'],
            description:
              'For boxes, cylinders, mailers, cartons and printed cards: the product spec, so it can be costed. null for anything else.',
          },
        },
      },
    },
  },
  additionalProperties: false,
} as const;

export class QuoteCreateSkill implements ChannelSkill<ResolvedQuoteCreate> {
  readonly name = CHANNEL_SKILLS.QUOTE_CREATE;
  readonly description =
    'Draft a new sales quote for a customer with line items and quantities. Use for messages asking to quote, prepare a quote, price or draft a proposal for a customer.';
  readonly examples = [
    'create a quote for Acme Corp: 5 Laptops at 1200 each and 10 Mice at 25',
    'quote for Brightline: 100 boxes of paper',
    'draft a quote for John Doe for 3 hours consulting at 150/hr',
    'new quote for Wayne Enterprises: 2 custom servers',
    'quote Beni Tsubaki 1000 rigid cylinders 72 x 128 mm with gold foil and an EVA insert',
  ];
  readonly requiredPermissions = [PERMISSIONS.QUOTE_CREATE];
  readonly jsonSchema = jsonSchema as unknown as Record<string, unknown>;
  readonly slotSchema = slotSchema;
  readonly promptVersion = 'quote-create/2';

  constructor(
    private readonly quotes: QuotesService,
    private readonly contacts: ContactsService,
    /** Prices packaging lines with the cost engine. Absent, those lines ask for a price. */
    private readonly rfq?: RfqCostingService | null,
  ) {}

  async resolve(
    slots: Record<string, unknown>,
    ctx: SkillContext,
  ): Promise<SkillResolution<ResolvedQuoteCreate>> {
    const working = { ...slots } as Record<string, unknown>;
    const parsed = slotSchema.safeParse(working);
    if (!parsed.success) {
      return {
        kind: 'refused',
        reason: 'I could not make sense of the quote details.',
      };
    }

    const customerQuery = (
      parsed.data.customerQuery ||
      (working.customerQuery as string) ||
      ''
    ).trim();
    if (!customerQuery) {
      return {
        kind: 'question',
        question:
          'Who is this quote for? Please provide the customer or company name.',
        slots: working,
      };
    }

    const rawLines = (parsed.data.lines ?? []).filter(
      (l) => l.itemQuery && l.itemQuery.trim().length > 0,
    );
    if (rawLines.length === 0) {
      return {
        kind: 'question',
        question: `What items or services and quantities should be included in the quote for ${customerQuery}?`,
        slots: working,
      };
    }

    const questions: string[] = [];
    const notes: string[] = [];
    const resolvedLines: ResolvedQuoteCreate['lines'] = [];
    let pricedCurrency: string | undefined;

    for (const l of rawLines) {
      const description = l.itemQuery!.trim();
      const quantity = l.qty && l.qty > 0 ? Math.round(l.qty) : undefined;
      const spec = rfqItemSpecSchema.safeParse(l.packaging);

      // A stated price is the user's own and always wins.
      if (l.unitPrice != null && l.unitPrice >= 0) {
        if (!quantity) {
          questions.push(`How many "${description}"?`);
          continue;
        }
        resolvedLines.push({
          description,
          quantity,
          unitPrice: l.unitPrice,
          subtotal: quantity * l.unitPrice,
        });
        continue;
      }

      if (spec.success && spec.data.kind !== 'other' && this.rfq) {
        const result = await this.rfq.costItem(ctx.organizationId, {
          ...spec.data,
          description: spec.data.description || description,
          quantity: quantity ?? spec.data.quantity ?? null,
        });
        if (result.status === 'priced' && result.item) {
          const item = result.item;
          pricedCurrency = pricedCurrency ?? result.currency;
          resolvedLines.push({
            description: item.description,
            quantity: Number(item.quantity),
            unitPrice: Number(item.unitPrice),
            subtotal: Number(item.subtotal),
            templateId: item.templateId,
            templateVersion: item.templateVersion,
            sku: item.sku,
            parameters: item.parameters,
            uom: item.uom,
            unitCost: item.cost?.unitCost,
          });
          notes.push(...result.assumptions);
          continue;
        }
        questions.push(...this.questionsFor(result));
        continue;
      }

      // Nothing to cost it from: ask rather than quote it at zero.
      questions.push(
        quantity
          ? `What unit price should I use for "${description}"?`
          : `How many "${description}", and at what unit price?`,
      );
    }

    if (questions.length > 0) {
      return {
        kind: 'question',
        question:
          questions.length === 1
            ? questions[0]
            : `To finish the quote for ${customerQuery} I need:\n${questions.map((q) => `• ${q}`).join('\n')}`,
        slots: working,
      };
    }

    const totalAmount = resolvedLines.reduce(
      (sum, line) => sum + line.subtotal,
      0,
    );
    const asked = parsed.data.currency?.toUpperCase();
    // Costed lines are in the template's currency; a quote cannot mix two.
    const currency = pricedCurrency ?? asked ?? 'USD';
    if (pricedCurrency && asked && asked !== pricedCurrency) {
      notes.push(
        `Costed in ${pricedCurrency}, the currency of the costing templates, not ${asked}.`,
      );
    }
    const title = parsed.data.title || `Quote for ${customerQuery}`;
    const showCost = ctx.permissions.includes(PERMISSIONS.QUOTE_VIEW_COST);

    return {
      kind: 'resolved',
      value: {
        customerName: customerQuery,
        title,
        currency,
        lines: resolvedLines,
        totalAmount,
        ...(notes.length ? { notes: [...new Set(notes)] } : {}),
        ...(resolvedLines.some((l) => l.templateId) ? { showCost } : {}),
      },
    };
  }

  /** What to ask so a packaging line can be priced, with prices per run when only the quantity is missing. */
  private questionsFor(result: RfqLineResult): string[] {
    if (!result.indicative?.length) return result.questions;
    const tiers = result.indicative
      .map(
        (b) =>
          `${b.quantity.toLocaleString('en-US')} at ${b.unitPrice.toFixed(2)} each`,
      )
      .join(', ');
    return result.questions.map(
      (q) =>
        `${q} For reference: ${tiers}${result.currency ? ` ${result.currency}` : ''}.`,
    );
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async preview(resolved: ResolvedQuoteCreate): Promise<string> {
    const linesText = resolved.lines
      .map((l) => {
        const line = `• ${l.quantity} × ${l.description} @ ${l.unitPrice.toFixed(2)} → ${l.subtotal.toFixed(2)}`;
        if (!resolved.showCost || l.unitCost === undefined) return line;
        const margin =
          l.unitPrice > 0
            ? ((l.unitPrice - l.unitCost) / l.unitPrice) * 100
            : 0;
        return `${line}\n  cost ${l.unitCost.toFixed(2)} each, margin ${margin.toFixed(0)}%`;
      })
      .join('\n');
    const notesText = resolved.notes?.length
      ? `Check: ${resolved.notes.join(' ')}\n\n`
      : '';

    return (
      `Draft Quote for ${resolved.customerName} (${resolved.lines.length} item${resolved.lines.length === 1 ? '' : 's'})\n\n` +
      `${linesText}\n\n` +
      `Total: ${resolved.totalAmount.toFixed(2)} ${resolved.currency}\n` +
      notesText +
      `Status: DRAFT (awaiting approval)\n\n` +
      `Reply YES to create this quote in the CRM, or NO to cancel.`
    );
  }

  async execute(
    resolved: ResolvedQuoteCreate,
    ctx: SkillContext,
  ): Promise<SkillOutcome> {
    const quote = await this.quotes.createQuote(ctx.organizationId, {
      title: resolved.title,
      customerName: resolved.customerName,
      currency: resolved.currency,
      items: resolved.lines.map((l, i) => ({
        id: `line-${i + 1}`,
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        subtotal: l.subtotal,
        type: 'product',
        // The template and its inputs, so the server re-costs the line itself.
        ...(l.templateId
          ? {
              templateId: l.templateId,
              templateVersion: l.templateVersion ?? null,
              sku: l.sku ?? null,
              parameters: l.parameters ?? null,
              uom: l.uom,
            }
          : {}),
      })),
      createdBy: 'HUMAN',
    });

    return {
      reply:
        `Created quote ${quote.quoteNumber} for ${quote.customerName} (${Number(quote.totalAmount).toFixed(2)} ${quote.currency}).\n\n` +
        `It is saved in DRAFT. You can view it in the CRM or reply "approve ${quote.quoteNumber}" to approve it. Its order and invoice are raised when the customer accepts it.`,
      resultType: 'QUOTE',
      resultId: quote.id,
    };
  }
}
