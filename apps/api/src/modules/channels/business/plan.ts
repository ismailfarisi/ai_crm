import {
  DOCUMENT_TIME_ZONE,
  PERMISSIONS as P,
  type Permission,
} from '@saas/shared';
import { z } from 'zod';

export const steps = [
  'gmail',
  'sales',
  'payments',
  'pricing',
  'summary',
  'reply',
  'quote',
] as const;
export const planSchema = z
  .object({
    steps: z
      .array(z.enum(steps))
      .min(1)
      .max(7)
      .transform((xs) => [...new Set(xs)].sort()),
    search: z.string().trim().max(100).default(''),
    unread: z.boolean().default(false),
    today: z.boolean().default(false),
  })
  .strict();
export type Plan = z.infer<typeof planSchema>;
export const cadenceSchema = z.enum(['daily', 'heartbeat', 'manual', 'paused']);
export type Cadence = z.infer<typeof cadenceSchema>;
export function allowed(plan: Plan, permissions: Permission[]) {
  const needs = {
    gmail: [P.EMAIL_READ],
    sales: [P.QUOTE_READ],
    payments: [P.INVOICE_READ],
    pricing: [P.QUOTE_READ],
    summary: [P.EMAIL_READ, P.AI_USE],
    reply: [P.EMAIL_READ, P.EMAIL_SEND, P.AI_USE],
    quote: [P.EMAIL_READ, P.QUOTE_CREATE, P.QUOTE_READ, P.AI_USE],
  };
  return (
    permissions.includes(P.ASSISTANT_USE) &&
    plan.steps.every((step) =>
      needs[step].every((p) => permissions.includes(p)),
    )
  );
}

export function nextRun(cadence: Cadence, now = new Date()) {
  if (cadence === 'heartbeat') return new Date(+now + 15 * 60000);
  if (cadence !== 'daily') return null;
  // Dubai is UTC+4 year-round.
  const day = new Intl.DateTimeFormat('sv-SE', {
    timeZone: DOCUMENT_TIME_ZONE,
  }).format(now);
  const morning = new Date(day + 'T08:00:00+04:00');
  return morning > now ? morning : new Date(+morning + 86400000);
}

export function describe(plan: Plan) {
  return [
    plan.steps.join(' + '),
    plan.unread ? 'unread' : '',
    plan.today ? 'today' : '',
    plan.search,
  ]
    .filter(Boolean)
    .join(' · ')
    .slice(0, 80);
}

// Only recognize dedicated commands here. Other staff messages stay with the
// existing skill router and its preview/confirmation state machine.
export function parsePlan(
  input: string,
  permissions: Permission[],
): Plan | null {
  const s = input.trim().replace(/[.!?]+$/, '');
  const brief =
    /\b(?:business|morning|daily) brief(?:ing)?\b|^brief(?:ing)?$|ملخص الصباح/i.test(
      s,
    );
  const mail =
    /\b(?:gmail|emails?|mails?|inbox|enquiries|inquiries)\b|البريد|الإيميل/i.test(
      s,
    );
  const payments =
    /overdue (?:payments?|invoices?)|unpaid invoices?|المدفوعات المتأخرة/i.test(
      s,
    );
  const sales =
    /expiring quotes?|quote follow.?ups?|عروض الأسعار المنتهية/i.test(s);
  if (!brief && !mail && !payments && !sales) return null;
  if (/^(?:please )?(?:send|delete|forward|archive|approve)\b/i.test(s))
    return null;
  const items: Plan['steps'] = [];
  if (mail || (brief && permissions.includes(P.EMAIL_READ)))
    items.push('gmail');
  if (payments || (brief && permissions.includes(P.INVOICE_READ)))
    items.push('payments');
  if (sales || (brief && permissions.includes(P.QUOTE_READ)))
    items.push('sales');
  if (mail && /summari[sz]e|summary|enquiries|inquiries|لخص/i.test(s))
    items.push('summary');
  if (mail && /draft (?:a )?(?:reply|response)|مسودة رد/i.test(s))
    items.push('reply');
  if (
    mail &&
    /(?:prepare|draft|create|make) (?:a )?quot(?:e|ation)s?|جهز عرض سعر/i.test(
      s,
    )
  )
    items.push('quote');
  if (/previous pric|past pric|price history/i.test(s)) items.push('pricing');
  if (!items.length) return null;
  const match = s.match(
    /(?:\b(?:from|about|matching)\s+|من )(.+?)(?=\s+(?:and|then|today)\b|[,;]|$)/i,
  );
  return planSchema.parse({
    steps: items,
    search:
      match?.[1]
        .replace(
          /^(?:the |my )?(?:latest |newest )?(?:gmail|emails?|inbox)$/i,
          '',
        )
        .slice(0, 100) ?? '',
    unread: /unread|غير المقروءة/i.test(s) || (!mail && brief),
    today: /today|اليوم/i.test(s),
  });
}

export function needsModel(plan: Plan) {
  return plan.steps.some(
    (s) => s === 'summary' || s === 'reply' || s === 'quote',
  );
}

// A repeated sequence of successful checks can become a single routine.
// Only combine compatible filters. Never add drafting or new model costs.
export function learnSequence(
  history: { plan: Plan; created_at: Date }[],
): Plan | null {
  const current = history[0]?.plan;
  const prior = history[1]?.plan;
  if (!current || !prior || needsModel(current) || needsModel(prior))
    return null;
  if (
    current.search !== prior.search ||
    current.today !== prior.today ||
    current.unread !== prior.unread
  )
    return null;
  const matches = (a: Plan, b: Plan) =>
    a.search === b.search &&
    a.today === b.today &&
    a.unread === b.unread &&
    a.steps.join() === b.steps.join();
  if (matches(current, prior)) return null;
  let repeats = 0;
  for (let i = 1; i < history.length; i++) {
    if (
      matches(history[i - 1].plan, current) &&
      matches(history[i].plan, prior) &&
      +history[i - 1].created_at - +history[i].created_at <= 10 * 60000
    )
      repeats++;
  }
  const steps = [...new Set([...prior.steps, ...current.steps])].sort();
  return repeats >= 2 &&
    steps.length > Math.max(prior.steps.length, current.steps.length)
    ? { ...current, steps }
    : null;
}
