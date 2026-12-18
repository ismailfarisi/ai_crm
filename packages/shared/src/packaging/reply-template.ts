/**
 * One reply to a request for quotation, with the same terms every time.
 *
 * Replies typed by hand drift: two sent the same day can promise two
 * production times. The terms live in one place, the shop's quoting
 * playbook, and every drafted reply uses them.
 */
export interface QuoteReplyTerms {
  /** e.g. "7 to 10 working days" */
  sampleLeadTime: string;
  /** e.g. "20 to 30 working days from sample approval" */
  productionLeadTime: string;
  /** e.g. "50% advance, balance on delivery" */
  payment: string;
  validityDays: number;
  /** e.g. "Prices exclude 5% VAT." Empty to leave out. */
  taxNote: string;
  /** e.g. "Delivery within the UAE is included." Empty to leave out. */
  deliveryNote: string;
}

/**
 * Default terms for UAE-made packaging. Production allows for a busy month;
 * a shop sets its own in its quoting playbook.
 */
export const QUOTE_REPLY_TERMS: QuoteReplyTerms = {
  sampleLeadTime: '7 to 10 working days',
  productionLeadTime: '20 to 30 working days from sample approval',
  payment: '50% advance, balance on delivery',
  validityDays: 15,
  taxNote: 'Prices exclude 5% VAT.',
  deliveryNote: '',
};

export interface QuoteReplyTier {
  quantity: number;
  unitPrice: number;
}

export interface QuoteReplyItem {
  description: string;
  tiers: QuoteReplyTier[];
  /** One short line under the item, e.g. what the price includes. */
  note?: string | null;
}

export interface QuoteReplyOption {
  label: string;
  /** Unit price at the item's first tier quantity. */
  unitPrice: number;
  saving: number;
}

export interface QuoteReplyInput {
  /** The person to greet, e.g. "Dimple". Omit for "Hi there". */
  recipientName?: string | null;
  /** First name to sign with. */
  senderName: string;
  companyName: string;
  currency: string;
  items: QuoteReplyItem[];
  /** One-off charges, e.g. plates and dies, quoted once per order. */
  oneOffs?: { label: string; amount: number }[];
  /** Cheaper builds to offer, if any. */
  options?: QuoteReplyOption[];
  /** Questions that would firm up the price. */
  questions?: string[];
  terms?: QuoteReplyTerms;
}

const money = (amount: number, currency: string) =>
  `${currency} ${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const pieces = (n: number) => `${n.toLocaleString('en-US')} pcs`;

/** The terms as the lines a reply ends with. */
export function quoteTermsLines(terms: QuoteReplyTerms = QUOTE_REPLY_TERMS): string[] {
  return [
    `Sample: ${terms.sampleLeadTime}.`,
    `Production: ${terms.productionLeadTime}.`,
    `Payment: ${terms.payment}.`,
    `These prices are valid for ${terms.validityDays} days.`,
    ...(terms.taxNote ? [terms.taxNote] : []),
    ...(terms.deliveryNote ? [terms.deliveryNote] : []),
  ];
}

/** The terms as one block for a quote's Terms field. */
export function quoteTermsText(terms: QuoteReplyTerms = QUOTE_REPLY_TERMS): string {
  return quoteTermsLines(terms).join('\n');
}

/**
 * The reply as plain text, ready for an email or WhatsApp: a greeting, the
 * prices by quantity, one-offs, cheaper options, questions, the terms and a
 * sign-off. No HTML or Markdown, so it pastes cleanly anywhere.
 */
export function renderQuoteReply(input: QuoteReplyInput): string {
  const terms = input.terms ?? QUOTE_REPLY_TERMS;
  const lines: string[] = [];
  lines.push(input.recipientName?.trim() ? `Hi ${input.recipientName.trim()},` : 'Hi there,', '');
  lines.push(
    input.items.length === 1
      ? 'Thank you for your enquiry. Here is our indicative price:'
      : 'Thank you for your enquiry. Here are our indicative prices:',
    '',
  );

  for (const item of input.items) {
    lines.push(item.description);
    for (const tier of item.tiers) {
      lines.push(`• ${pieces(tier.quantity)}: ${money(tier.unitPrice, input.currency)} each`);
    }
    if (item.note?.trim()) lines.push(item.note.trim());
    lines.push('');
  }

  if (input.oneOffs?.length) {
    lines.push('One-off charges for the order:');
    for (const oneOff of input.oneOffs) lines.push(`• ${oneOff.label}: ${money(oneOff.amount, input.currency)}`);
    lines.push('');
  }

  if (input.options?.length) {
    lines.push('If you would like to bring the price down, we can also offer:');
    for (const option of input.options) {
      lines.push(
        `• ${option.label}: ${money(option.unitPrice, input.currency)} each (saves ${money(option.saving, input.currency)})`,
      );
    }
    lines.push('');
  }

  if (input.questions?.length) {
    lines.push('To firm up the price, could you confirm:');
    for (const question of input.questions) lines.push(`• ${question}`);
    lines.push('');
  }

  lines.push(...quoteTermsLines(terms), '');
  lines.push('Best regards,', input.senderName, input.companyName);
  return lines.join('\n');
}
