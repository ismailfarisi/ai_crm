import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  correctionFields,
  correctionProduct,
  correctionValue,
  quoteCorrections,
  type QuoteCorrection,
  type QuoteSuggestion,
  type QuoteLineItem,
} from '@saas/shared';
import { Quote, QuoteCreatedBy, QuoteStatus } from './entities/quote.entity';

const schema = z
  .array(
    z
      .object({
        lineId: z.string().min(1).max(150),
        field: z.enum(correctionFields),
        from: z.number(),
        to: z.number(),
      })
      .strict(),
  )
  .min(1)
  .max(50);

type Context = Pick<
  Quote,
  'customerId' | 'customerEmail' | 'currency' | 'items'
>;
export type Source = Context &
  Pick<Quote, 'id' | 'quoteNumber'> & { aiCorrections: Stored[] };
type Stored = QuoteCorrection & {
  scope: string;
  actor: string;
  recordedAt: string;
};

function scope(
  quote: Context,
  item: QuoteLineItem,
  field: QuoteCorrection['field'],
) {
  const customer = quote.customerId
    ? ['id', quote.customerId]
    : ['email', quote.customerEmail?.trim().toLowerCase()];
  const product = correctionProduct(item);
  if (!customer[1] || !product) return null;
  return createHash('sha256')
    .update(
      JSON.stringify([
        customer,
        quote.currency,
        product,
        field === 'quantity' ? null : item.quantity,
      ]),
    )
    .digest('hex');
}

export function validateCorrections(
  before: Quote,
  after: Quote,
  sent: QuoteLineItem[] | undefined,
  selection: unknown,
  actor: string | null,
): Stored[] {
  const parsed = schema.safeParse(selection);
  if (
    !parsed.success ||
    !actor ||
    before.createdBy !== QuoteCreatedBy.AI ||
    before.status !== QuoteStatus.DRAFT ||
    !sent ||
    before.acceptedAt
  )
    throw new BadRequestException('Choose line edits on an AI draft.');
  const edits = quoteCorrections(before.items, sent);
  const keys = new Set<string>();
  return parsed.data.map((edit) => {
    const { lineId, field, from, to } = edit;
    const original = before.items.filter((i) => i.id === lineId);
    const saved = after.items.filter((i) => i.id === lineId);
    const key = JSON.stringify([lineId, field]);
    const fingerprint = saved.length === 1 && scope(after, saved[0], field);
    if (
      !fingerprint ||
      keys.has(key) ||
      original.length !== 1 ||
      sent.filter((i) => i.id === lineId).length !== 1 ||
      scope(before, original[0], field) !== fingerprint ||
      correctionValue(saved[0], field) !== to ||
      !edits.some(
        (e) =>
          e.lineId === lineId &&
          e.field === field &&
          e.from === from &&
          e.to === to,
      )
    )
      throw new BadRequestException(
        'A selected edit no longer matches the saved product, customer or price. Review it before saving.',
      );
    keys.add(key);
    return {
      ...edit,
      scope: fingerprint,
      actor,
      recordedAt: new Date().toISOString(),
    };
  });
}

// One vote per approved quote. Suppress conflicting advice instead of
// choosing a price or quantity on the customer's behalf.
export function suggestCorrections(
  target: Context,
  sources: Source[],
): QuoteSuggestion[] {
  const votes = new Map<string, Map<number, Set<string>>>();
  const latest = new Map<string, Source>();
  for (const source of sources) {
    const lines = new Map(source.items.map((item) => [item.id, item]));
    for (const edit of source.aiCorrections) {
      const line = lines.get(edit.lineId);
      if (
        !line ||
        scope(source, line, edit.field) !== edit.scope ||
        correctionValue(line, edit.field) !== edit.to
      )
        continue;
      const key = JSON.stringify([edit.scope, edit.field, edit.from]);
      const options = votes.get(key) ?? new Map<number, Set<string>>();
      const ids = options.get(edit.to) ?? new Set<string>();
      ids.add(source.id);
      options.set(edit.to, ids);
      votes.set(key, options);
      if (!latest.has(key)) latest.set(key, source);
    }
  }
  const result: QuoteSuggestion[] = [];
  for (const line of target.items) {
    for (const field of correctionFields) {
      const from = correctionValue(line, field);
      if (typeof from !== 'number') continue;
      const key = JSON.stringify([scope(target, line, field), field, from]);
      const options = votes.get(key);
      const source = latest.get(key);
      if (!source || !options || options.size !== 1) continue;
      const [to, ids] = [...options][0];
      result.push({
        lineId: line.id,
        field,
        from,
        to,
        quoteId: source.id,
        quoteNumber: source.quoteNumber,
        support: ids.size,
      });
    }
  }
  return result.slice(0, 10);
}
