import { HttpException } from '@nestjs/common';
import { z } from 'zod';
import {
  CHANNEL_SKILLS,
  comparePoToQuote,
  PERMISSIONS,
  type PoReading,
  type QuoteLineItem,
  type SkillOutcome,
  type SkillResolution,
} from '@saas/shared';
import { QuotesService } from '../../quotes/quotes.service';
import { OrdersService } from '../../orders/orders.service';
import {
  isPoFileType,
  PO_MAX_BYTES,
  poFileContent,
  PoReaderService,
  quoteForPoCheck,
} from '../../orders/po-reader.service';
import type { ChannelsService } from '../channels.service';
import type { InboundMedia } from '../interfaces/channel-driver.interface';
import {
  Quote,
  QuoteCreatedBy,
  QuoteStatus,
} from '../../quotes/entities/quote.entity';
import type { ChannelSkill, SkillContext } from './skill.types';

const QUOTE_NUMBER_PATTERN = /QT-\d{4}-\d+/i;
// The reference must hold a digit, so "PO attached" is not read as PO "attached".
const PO_NUMBER_PATTERN =
  /\b(?:P\.?O\.?|PURCHASE\s*ORDER)(?:[-\s#:]+|\s*#\s*|(?=\d))((?=[A-Z_-]*\d)[A-Z0-9_-]+)/i;

/** Working state kept between turns. Underscored, so the extractor never sees it. */
const PO_KEY = '_po';
const MEDIA_KEY = '_media';

const slotSchema = z.object({
  customerPoNumber: z.string().optional(),
  quoteNumber: z.string().optional(),
  customerName: z.string().optional(),
  customerEmail: z.string().email('Invalid email address').optional(),
  description: z.string().optional(),
  totalAmount: z.number().positive().optional(),
});

/**
 * What `execute` creates for a NEW_QUOTE order. Carried in the pending
 * conversation (jsonb) rather than persisted at resolve time, so a NO or an
 * expired confirmation leaves nothing behind.
 */
export interface PendingNewQuote {
  title: string;
  customerName: string;
  customerEmail?: string;
  prompt: string;
  notes: string;
  totalAmount?: number;
  currency?: string;
  /** The lines the customer priced on their PO, kept as they are. */
  items?: { description: string; quantity: number; unitPrice: number }[];
}

export interface ResolvedSalesOrderFromDocument {
  mode: 'MATCHED_QUOTE' | 'NEW_QUOTE';
  /** Null for NEW_QUOTE until `execute` creates it. */
  quoteId: string | null;
  newQuote?: PendingNewQuote;
  quoteNumber: string;
  customerPoNumber: string;
  customerName: string;
  totalAmount: number;
  currency: string;
  itemsCount: number;
  /** How the customer's PO differs from the quote, in words. Empty when it matches. */
  differences?: string[];
  /** The delivery date the PO asks for, YYYY-MM-DD. */
  deliveryDate?: string | null;
}

const jsonSchema = {
  type: 'object',
  properties: {
    customerPoNumber: {
      type: 'string',
      description:
        'The customer purchase order reference, e.g. "PO-9912" or "PO#1234", if any.',
    },
    quoteNumber: {
      type: 'string',
      description:
        'The internal quote number referenced, e.g. "QT-2026-0004", if any.',
    },
    customerName: {
      type: 'string',
      description: 'The customer or company name placing the purchase order.',
    },
    customerEmail: {
      type: 'string',
      description: 'Customer email address if stated in the message',
    },
    description: {
      type: 'string',
      description:
        'Brief description of what was ordered if this is a new purchase order without a prior quote.',
    },
    totalAmount: {
      type: 'number',
      description: 'The total value stated in the purchase order, if any.',
    },
  },
  additionalProperties: false,
} as const;

export class SalesOrderFromDocumentSkill implements ChannelSkill<ResolvedSalesOrderFromDocument> {
  readonly name = CHANNEL_SKILLS.SALES_ORDER_FROM_DOCUMENT;
  readonly description =
    'Convert a customer purchase order document or message into a confirmed sales order, matching an existing open quote or provisioning a new order.';
  readonly examples = [
    'customer sent PO-9912 for quote QT-2026-0004',
    'create sales order from customer PO-4551 for Acme Corp: 500 units of custom boxes',
    'customer PO-1029 approving our quote QT-2026-0010',
    'turn customer PO-8831 into an order',
  ];
  readonly requiredPermissions = [PERMISSIONS.SALES_ORDER_UPDATE];
  readonly jsonSchema = jsonSchema as unknown as Record<string, unknown>;
  readonly slotSchema = slotSchema;
  readonly promptVersion = 'so-from-doc/2';
  // A PO sent as a PDF or photo is read and checked against the quote.
  readonly attachment = 'optional' as const;

  constructor(
    private readonly quotes: QuotesService,
    private readonly orders: OrdersService,
    private readonly poReader?: PoReaderService,
    private readonly channels?: () => ChannelsService,
  ) {}

  /**
   * Reads the PO file sent with the message, once; later turns reuse the
   * reading kept in the slots. A string is a reason to refuse.
   */
  private async readFile(
    slots: Record<string, unknown>,
    ctx: SkillContext,
  ): Promise<PoReading | null | string> {
    const kept = slots[PO_KEY] as PoReading | undefined;
    if (kept) return kept;
    const media =
      (slots[MEDIA_KEY] as InboundMedia | undefined) ?? ctx.attachment;
    if (!media || !this.poReader || !this.channels) return null;
    if (!isPoFileType(media.mimeType)) {
      return 'I can read purchase orders sent as a PDF or a photo (JPEG, PNG or WebP).';
    }
    try {
      const file = await this.channels().downloadMedia(
        ctx.organizationId,
        ctx.provider,
        media.id,
        PO_MAX_BYTES,
      );
      const { reading } = await this.poReader.read(
        ctx.organizationId,
        poFileContent(file.buffer, media.mimeType, media.filename),
        ctx.message,
        ctx.userId,
      );
      if (!reading) return "I couldn't read that purchase order.";
      if (!reading.is_purchase_order) {
        return 'That does not look like a purchase order. It may be a quotation, an invoice or a delivery note.';
      }
      return reading;
    } catch (err) {
      // Refused, never thrown: a thrown error fails the webhook, and the
      // provider's redelivery would read the same file again.
      const reason =
        err instanceof HttpException
          ? err.message
          : 'the file could not be fetched or read';
      return `I couldn't read that purchase order: ${reason}`;
    }
  }

  async resolve(
    slots: Record<string, unknown>,
    ctx: SkillContext,
  ): Promise<SkillResolution<ResolvedSalesOrderFromDocument>> {
    const parsed = slotSchema.safeParse(slots);
    if (!parsed.success) {
      return {
        kind: 'refused',
        reason: 'I could not make sense of the purchase order.',
      };
    }
    const read = await this.readFile(slots, ctx);
    if (typeof read === 'string') return { kind: 'refused', reason: read };
    const reading = read ?? undefined;
    // What the message says wins; the file fills the rest.
    const data = {
      ...parsed.data,
      customerPoNumber:
        parsed.data.customerPoNumber ?? reading?.po_number ?? undefined,
      quoteNumber: parsed.data.quoteNumber ?? reading?.quote_number ?? undefined,
      customerName:
        parsed.data.customerName ?? reading?.customer_name ?? undefined,
      totalAmount:
        parsed.data.totalAmount ??
        (reading?.total && reading.total > 0 ? reading.total : undefined),
    };
    if (reading) {
      slots = { ...slots, [PO_KEY]: reading };
      delete slots[MEDIA_KEY];
    }

    const poMatch =
      PO_NUMBER_PATTERN.exec(ctx.message) ??
      (data.customerPoNumber
        ? PO_NUMBER_PATTERN.exec(data.customerPoNumber)
        : null);
    const customerPo = poMatch
      ? poMatch[0].trim()
      : data.customerPoNumber?.trim() || 'Customer-PO';

    const quoteMatch =
      QUOTE_NUMBER_PATTERN.exec(ctx.message) ??
      (data.quoteNumber ? QUOTE_NUMBER_PATTERN.exec(data.quoteNumber) : null);
    const rawQuoteNumber = quoteMatch
      ? quoteMatch[0].toUpperCase()
      : data.quoteNumber
        ? data.quoteNumber.trim().toUpperCase()
        : null;

    if (rawQuoteNumber) {
      const quote = await this.quotes.findQuoteByNumber(
        ctx.organizationId,
        rawQuoteNumber,
      );
      if (!quote) {
        return {
          kind: 'refused',
          reason: `I couldn't find quote ${rawQuoteNumber}.`,
        };
      }
      return this.resolveExistingQuote(quote, customerPo, ctx, reading);
    }

    if (data.customerName) {
      const openQuotes = await this.quotes.findOpenQuotesForCustomer(
        ctx.organizationId,
        data.customerName,
      );

      if (openQuotes.length === 1) {
        return this.resolveExistingQuote(
          openQuotes[0],
          customerPo,
          ctx,
          reading,
        );
      }
      if (openQuotes.length > 1) {
        return {
          kind: 'question',
          question: `Found multiple open quotes for "${data.customerName}": ${openQuotes
            .map((q) => `${q.quoteNumber} (${q.totalAmount} ${q.currency})`)
            .join(', ')}. Which quote does ${customerPo} approve?`,
          slots,
        };
      }
    }

    if (data.customerName || data.description) {
      if (
        !ctx.permissions.includes(PERMISSIONS.QUOTE_CREATE) ||
        !ctx.permissions.includes(PERMISSIONS.QUOTE_APPROVE)
      ) {
        return {
          kind: 'refused',
          reason:
            'Creating a new order requires permission to create and approve quotes.',
        };
      }

      const customerEmail =
        data.customerEmail ||
        (ctx.senderIdentifier.includes('@') ? ctx.senderIdentifier : undefined);

      // Resolution only describes the quote. `resolve` runs before the user
      // has confirmed anything (and again on every collecting turn), so
      // creating here left an orphaned AI draft behind every NO or expiry.
      const customerName = data.customerName || 'General Customer';
      const items = (reading?.lines ?? [])
        .filter((l) => l.quantity && (l.unit_price ?? l.line_total) != null)
        .map((l) => ({
          description: l.description,
          quantity: l.quantity as number,
          unitPrice:
            l.unit_price ?? (l.line_total as number) / (l.quantity as number),
        }));
      // The PO's own currency, else the organisation's.
      const currency =
        reading?.currency?.toUpperCase() ||
        (await this.quotes.newQuoteDefaults(ctx.organizationId, null))
          .currency;
      return {
        kind: 'resolved',
        value: {
          mode: 'NEW_QUOTE',
          quoteId: null,
          newQuote: {
            title: `PO ${customerPo}: ${data.description || 'Customer Order'}`,
            customerName,
            ...(customerEmail ? { customerEmail } : {}),
            prompt: `Customer PO: ${customerPo}\nOrder: ${data.description || 'Customer order from chat'}\nAmount: ${data.totalAmount || 0}`,
            notes: `Customer PO: ${customerPo}`,
            ...(data.totalAmount !== undefined
              ? { totalAmount: data.totalAmount }
              : {}),
            currency,
            ...(items.length ? { items } : {}),
          },
          quoteNumber: '(new)',
          customerPoNumber: customerPo,
          customerName: data.customerName || 'Customer',
          totalAmount: data.totalAmount || 0,
          currency,
          itemsCount: items.length || 1,
          ...(reading?.delivery_date
            ? { deliveryDate: reading.delivery_date }
            : {}),
        },
      };
    }

    return {
      kind: 'question',
      question:
        'Which quote or customer is this purchase order for? Send the quote number (e.g. "QT-2026-0004") or the customer name and PO reference.',
      slots,
    };
  }

  private async resolveExistingQuote(
    quote: Quote,
    customerPo: string,
    ctx: SkillContext,
    reading?: PoReading,
  ): Promise<SkillResolution<ResolvedSalesOrderFromDocument>> {
    const existingOrder = await this.orders.findByQuote(
      ctx.organizationId,
      quote.id,
    );
    if (existingOrder && existingOrder.status !== 'CANCELLED') {
      return {
        kind: 'refused',
        reason: `Quote ${quote.quoteNumber} already has Sales Order ${existingOrder.orderNumber}.`,
      };
    }

    if (
      quote.status !== QuoteStatus.DRAFT &&
      quote.status !== QuoteStatus.AWAITING_APPROVAL
    ) {
      return {
        kind: 'refused',
        reason: `Quote ${quote.quoteNumber} is already ${String(quote.status).toLowerCase()} — nothing to approve.`,
      };
    }

    return {
      kind: 'resolved',
      value: {
        mode: 'MATCHED_QUOTE',
        quoteId: quote.id,
        quoteNumber: quote.quoteNumber ?? '(unnumbered)',
        customerPoNumber: customerPo,
        customerName: quote.customerName,
        totalAmount: quote.totalAmount,
        currency: quote.currency,
        itemsCount: (quote.items || []).length,
        ...(reading
          ? {
              differences: comparePoToQuote(
                reading,
                quoteForPoCheck(quote),
              ).map((d) => d.text),
              deliveryDate: reading.delivery_date,
            }
          : {}),
      },
    };
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async preview(
    resolved: ResolvedSalesOrderFromDocument,
    _ctx: SkillContext,
  ): Promise<string> {
    const modeDesc =
      resolved.mode === 'MATCHED_QUOTE'
        ? `Create Sales Order for ${resolved.customerName} against ${resolved.customerPoNumber} by approving quote ${resolved.quoteNumber}?`
        : resolved.quoteId
          ? `Create and provision Sales Order for ${resolved.customerName} from customer ${resolved.customerPoNumber} (Quote ${resolved.quoteNumber})?`
          : `Create a new quote and provision a Sales Order for ${resolved.customerName} from customer ${resolved.customerPoNumber}?`;

    const checked =
      resolved.differences === undefined
        ? ''
        : resolved.differences.length
          ? `The PO does not match the quote:\n${resolved.differences.map((d) => `• ${d}`).join('\n')}\n\n`
          : 'The PO matches the quote: same lines, quantities, prices and total.\n\n';
    const delivery = resolved.deliveryDate
      ? `Delivery asked for: ${resolved.deliveryDate}\n`
      : '';

    return (
      `${modeDesc}\n\n` +
      checked +
      `Total: ${resolved.totalAmount} ${resolved.currency} (${resolved.itemsCount} line items)\n` +
      delivery +
      `This will provision a sales order and issue any initial billing stage invoice.\n\n` +
      `Reply YES to confirm or NO to cancel.`
    );
  }

  async execute(
    resolved: ResolvedSalesOrderFromDocument,
    ctx: SkillContext,
  ): Promise<SkillOutcome> {
    let quoteId = resolved.quoteId;
    let quoteNumber = resolved.quoteNumber;
    let needsApproval = true;
    if (!quoteId) {
      if (!resolved.newQuote) {
        throw new Error('Nothing to create: the order has no quote details.');
      }
      // Created only now, after the user's YES.
      const { items, ...newQuote } = resolved.newQuote;
      const created = await this.quotes.createQuote(ctx.organizationId, {
        ...newQuote,
        customerEmail: newQuote.customerEmail,
        createdBy: QuoteCreatedBy.AI,
        // The customer's own prices, kept as they are.
        ...(items?.length
          ? {
              items: items.map(
                (line, i): QuoteLineItem => ({
                  id: `line-${i + 1}`,
                  description: line.description,
                  quantity: line.quantity,
                  unitPrice: line.unitPrice,
                  subtotal: line.quantity * line.unitPrice,
                  type: 'product',
                }),
              ),
            }
          : {}),
      });
      quoteId = created.id;
      quoteNumber = created.quoteNumber || quoteNumber;
      // Idempotency: record the created quote on `resolved` itself. That
      // object is the conversation's `slots[RESOLVED_KEY]`, and when execute
      // throws ChannelCommandService writes those slots back before offering
      // "Reply YES to try again" — so the retry finds `quoteId` set and
      // retries only the approval instead of raising a second quote.
      resolved.quoteId = quoteId;
      resolved.quoteNumber = quoteNumber;
    } else if (resolved.mode === 'MATCHED_QUOTE') {
      // A second YES (another person answering the same notice, or a retry)
      // must not approve twice.
      const existingOrder = await this.orders.findByQuote(
        ctx.organizationId,
        quoteId,
      );
      if (existingOrder && existingOrder.status !== 'CANCELLED') {
        return {
          reply: `Quote ${resolved.quoteNumber} already has Sales Order ${existingOrder.orderNumber}.`,
          resultType: 'SALES_ORDER',
          resultId: existingOrder.id,
        };
      }
    } else if (resolved.mode === 'NEW_QUOTE') {
      // `resolve` never sets a quoteId for NEW_QUOTE, so this quote was made
      // by an earlier attempt. That attempt may have got as far as approving.
      const existing = await this.quotes.findQuoteById(ctx.organizationId, quoteId);
      needsApproval = existing.status !== QuoteStatus.APPROVED;
    }

    if (needsApproval) {
      await this.quotes.sendSignal(ctx.organizationId, quoteId, 'APPROVE');
    }
    const order = await this.orders.findByQuote(ctx.organizationId, quoteId);

    const orderNum = order ? order.orderNumber : '(provisioned)';
    return {
      reply: `Created Sales Order ${orderNum} for ${resolved.customerName} from ${resolved.customerPoNumber} (Quote ${quoteNumber}).`,
      resultType: 'SALES_ORDER',
      resultId: order ? order.id : quoteId,
    };
  }
}
