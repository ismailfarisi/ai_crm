import { z } from 'zod';
import {
  CHANNEL_SKILLS,
  PERMISSIONS,
  RFQ_ITEM_JSON_SCHEMA,
  checkHouseRules,
  quoteTermsText,
  rfqItemSpecSchema,
  type QuoteLineItem,
  type RfqItemSpec,
  type SkillOutcome,
  type SkillResolution,
} from '@saas/shared';
import { QuotesService } from '../../quotes/quotes.service';
import { ContactsService } from '../../contacts/contacts.service';
import type {
  RfqContext,
  RfqCostingService,
  RfqLineResult,
} from '../../catalog/rfq-costing.service';
import { reviewPoints } from '../../catalog/rfq-draft-notes';
import type { ChannelSkill, SkillContext } from './skill.types';

const packagingKind = rfqItemSpecSchema.pick({ kind: true });

/** The customer records a quote can be linked to, looked up by name. */
export interface QuoteCustomerLookup {
  matchByName(
    tenantId: string,
    name: string,
  ): Promise<
    {
      id: string;
      companyName: string;
      email: string | null;
    }[]
  >;
  ownedToolingIds(tenantId: string, customerId: string): Promise<string[]>;
}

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
    /** Tooling the customer already owns, so a re-cost keeps it uncharged. */
    toolingAlreadyOwned?: string[] | null;
    uom?: string;
    unitCost?: number;
    /**
     * On the line that bills a template line's tooling in full: the index in
     * `lines` of the template line it belongs to.
     */
    toolingForLine?: number;
  }[];
  totalAmount: number;
  /** Shown in the preview: choices made for the customer, and cost notes. */
  notes?: string[];
  /** Whether the person asking may see cost and margin. */
  showCost?: boolean;
  /** House rules the request breaks; shown to everyone. */
  ruleFlags?: string[];
  /**
   * Prices below past quotes, bought-in part costs and cheaper builds. They
   * name other customers and costs, so only set when `showCost` is.
   */
  review?: string[];
  /** The shop's standard terms, put on the quote. */
  termsAndConditions?: string;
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
        '3-letter currency code if mentioned, e.g. "USD", "EUR". Omit if not mentioned: the customer\'s or the organisation\'s own currency is used.',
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
    'quote Lumen Botanicals 1000 rigid cylinders 72 x 128 mm with gold foil and an EVA insert',
  ];
  readonly requiredPermissions = [PERMISSIONS.QUOTE_CREATE];
  readonly jsonSchema = jsonSchema as unknown as Record<string, unknown>;
  readonly slotSchema = slotSchema;
  readonly promptVersion = 'quote-create/3';

  constructor(
    private readonly quotes: QuotesService,
    private readonly contacts: ContactsService,
    /** Prices packaging lines with the cost engine. Absent, those lines ask for a price. */
    private readonly rfq?: RfqCostingService | null,
    /** Links the quote to a customer record. Absent, the name stays free text. */
    private readonly customers?: QuoteCustomerLookup | null,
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

    // The customer record, when the name points at exactly one: the quote
    // then carries its email, address, tax treatment and currency, and the
    // tooling they already paid for is not charged again.
    let customer: {
      id: string;
      companyName: string;
      email: string | null;
    } | null = null;
    let ownedTooling: string[] = [];
    if (this.customers) {
      const matches = await this.customers.matchByName(
        ctx.organizationId,
        customerQuery,
      );
      if (matches.length > 1) {
        return {
          kind: 'question',
          question: `More than one customer matches "${customerQuery}": ${matches
            .map((m) => m.companyName)
            .join(', ')}. Which one is the quote for?`,
          slots: working,
        };
      }
      if (matches.length === 1) {
        customer = matches[0];
        ownedTooling = await this.customers.ownedToolingIds(
          ctx.organizationId,
          customer.id,
        );
      }
    }

    const questions: string[] = [];
    const notes: string[] = [];
    const resolvedLines: ResolvedQuoteCreate['lines'] = [];
    let pricedCurrency: string | undefined;
    let statedPrices = false;
    // Loaded once for every packaging line: the playbook and past prices.
    let rfqContext: RfqContext | undefined;
    const specs: RfqItemSpec[] = [];
    const costed: RfqLineResult[] = [];

    for (const l of rawLines) {
      const description = l.itemQuery!.trim();
      const quantity = l.qty;
      // The full spec may itself be invalid because of a fractional piece count.
      const kind = packagingKind.safeParse(l.packaging);
      if (
        kind.success &&
        kind.data.kind !== 'other' &&
        quantity != null &&
        !Number.isInteger(quantity)
      ) {
        questions.push(
          `How many whole pieces of "${description}" should I quote?`,
        );
        continue;
      }
      const spec = rfqItemSpecSchema.safeParse(l.packaging);
      const rfq =
        spec.success && spec.data.kind !== 'other' ? this.rfq : undefined;

      // A stated price is the user's own and always wins.
      if (l.unitPrice != null && l.unitPrice >= 0) {
        if (spec.success && rfq) {
          // Not costed, but still part of the job the house rules look at.
          rfqContext ??= await rfq.context(ctx.organizationId);
          specs.push({
            ...spec.data,
            description: spec.data.description || description,
            quantity: quantity ?? spec.data.quantity ?? null,
          });
        }
        statedPrices = true;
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

      if (spec.success && rfq) {
        rfqContext ??= await rfq.context(ctx.organizationId);
        const itemSpec: RfqItemSpec = {
          ...spec.data,
          description: spec.data.description || description,
          quantity: quantity ?? spec.data.quantity ?? null,
        };
        specs.push(itemSpec);
        const result = ownedTooling.length
          ? await rfq.costItem(ctx.organizationId, itemSpec, rfqContext, {
              toolingAlreadyOwned: ownedTooling,
            })
          : await rfq.costItem(ctx.organizationId, itemSpec, rfqContext);
        costed.push(result);
        if (
          result.status === 'priced' &&
          result.item &&
          pricedCurrency &&
          result.currency &&
          result.currency !== pricedCurrency
        ) {
          // A quote has one currency: re-labelling these amounts would misprice the line.
          questions.push(
            `"${description}" is costed in ${result.currency}, and the other lines in ${pricedCurrency}. What unit price in ${pricedCurrency} should I use for it?`,
          );
          continue;
        }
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
            ...(item.toolingAlreadyOwned?.length
              ? { toolingAlreadyOwned: [...item.toolingAlreadyOwned] }
              : {}),
            uom: item.uom,
            unitCost: item.cost?.unitCost,
          });
          // Tooling billed in full ("whole cost on first order") comes from
          // the cost engine as its own line; dropping it loses the die cost.
          const tooling = result.toolingItem;
          if (tooling) {
            resolvedLines.push({
              description: tooling.description,
              quantity: Number(tooling.quantity),
              unitPrice: Number(tooling.unitPrice),
              subtotal: Number(tooling.subtotal),
              uom: tooling.uom,
              unitCost: tooling.cost?.unitCost,
              toolingForLine: resolvedLines.length - 1,
            });
          }
          notes.push(...result.assumptions);
          questions.push(
            ...result.extras.flatMap((extra) =>
              extra.question ? [extra.question] : [],
            ),
          );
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

    const asked = parsed.data.currency?.trim().toUpperCase() || undefined;
    if (statedPrices && pricedCurrency && asked && asked !== pricedCurrency) {
      questions.push(
        `The template prices are in ${pricedCurrency} and your prices are in ${asked}. What are the stated unit prices in ${pricedCurrency}, or the template unit prices in ${asked}?`,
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
    // Costed lines are in the template's currency; a quote cannot mix two.
    // Otherwise the customer's own currency, then the organisation's.
    const currency =
      pricedCurrency ??
      asked ??
      (await this.quotes.newQuoteDefaults(ctx.organizationId, customer?.id))
        .currency;
    if (pricedCurrency && asked && asked !== pricedCurrency) {
      notes.push(
        `Costed in ${pricedCurrency}, the currency of the costing templates, not ${asked}.`,
      );
    } else if (pricedCurrency && statedPrices && !asked) {
      notes.push(`Prices you gave are taken as ${pricedCurrency}.`);
    }
    const title = parsed.data.title || `Quote for ${customerQuery}`;
    const showCost = ctx.permissions.includes(PERMISSIONS.QUOTE_VIEW_COST);
    const jobFlags = rfqContext
      ? checkHouseRules(
          specs.map((item) => ({
            kind: item.kind,
            description: [item.description, ...(item.extras ?? [])].join(', '),
            insert: item.insert && item.insert !== 'none' ? item.insert : null,
            covering: item.covering ?? null,
          })),
          rfqContext.playbook.houseRules,
        ).filter((flag) => flag.itemIndex === undefined)
      : [];
    const points = reviewPoints(costed, jobFlags);
    // Prices for the other quantities asked are selling prices, so anyone
    // drafting the quote may see them; costs stay with those allowed.
    const review = [
      ...(showCost ? [...points.prices, ...points.parts, ...points.cheaper] : []),
      ...points.quantities,
    ];

    return {
      kind: 'resolved',
      value: {
        customerName: customer?.companyName ?? customerQuery,
        ...(customer
          ? {
              customerId: customer.id,
              ...(customer.email ? { customerEmail: customer.email } : {}),
            }
          : {}),
        title,
        currency,
        lines: resolvedLines,
        totalAmount,
        ...(notes.length ? { notes: [...new Set(notes)] } : {}),
        ...(resolvedLines.some((l) => l.templateId) ? { showCost } : {}),
        ...(points.rules.length ? { ruleFlags: points.rules } : {}),
        ...(review.length ? { review } : {}),
        ...(rfqContext
          ? {
              termsAndConditions: quoteTermsText(
                rfqContext.playbook.replyTerms,
              ),
            }
          : {}),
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
    const rulesText = resolved.ruleFlags?.length
      ? `House rules:\n${resolved.ruleFlags.map((r) => `• ${r}`).join('\n')}\n\n`
      : '';
    const reviewText = resolved.review?.length
      ? `Before you send:\n${resolved.review.map((r) => `• ${r}`).join('\n')}\n\n`
      : '';

    return (
      `Draft Quote for ${resolved.customerName} (${resolved.lines.length} item${resolved.lines.length === 1 ? '' : 's'})\n\n` +
      `${linesText}\n\n` +
      `Total: ${resolved.totalAmount.toFixed(2)} ${resolved.currency}\n` +
      notesText +
      rulesText +
      reviewText +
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
      ...(resolved.customerId ? { customerId: resolved.customerId } : {}),
      ...(resolved.customerEmail
        ? { customerEmail: resolved.customerEmail }
        : {}),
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
              toolingAlreadyOwned: l.toolingAlreadyOwned?.length
                ? [...l.toolingAlreadyOwned]
                : null,
              uom: l.uom,
            }
          : {}),
        // Linked to its template line, so the server re-costs it from that
        // line's breakdown like one added in the editor.
        ...(l.toolingForLine != null
          ? {
              toolingForLineId: `line-${l.toolingForLine + 1}`,
              uom: l.uom,
            }
          : {}),
      })),
      ...(resolved.termsAndConditions
        ? { termsAndConditions: resolved.termsAndConditions }
        : {}),
      ...(resolved.ruleFlags?.length || resolved.review?.length
        ? {
            reviewNotes: [
              ...(resolved.ruleFlags ?? []),
              ...(resolved.review ?? []),
            ]
              .map((r) => `- ${r}`)
              .join('\n'),
          }
        : {}),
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
