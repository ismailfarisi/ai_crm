/**
 * Tracking requests for quotation in a shared mailbox, so none waits.
 *
 * In a shared info@ inbox, requests sit for weeks and a customer's follow-up
 * can go unseen. This reads threads the CRM has already synced and says which
 * are unanswered, for how long, and which were only forwarded inside the
 * company.
 *
 * Pure: it reads threads it is given and never touches a mailbox.
 */
export interface TrackedMessage {
  fromEmail: string;
  toEmails: string[];
  ccEmails?: string[];
  sentAt: Date | string;
  subject?: string | null;
  bodyText?: string | null;
}

export interface TrackedThread {
  id: string;
  subject: string | null;
  messages: TrackedMessage[];
}

export type EnquiryKind = 'rfq' | 'follow_up' | 'other';
export type EnquiryStatus = 'answered' | 'waiting' | 'overdue' | 'forwarded_only';

export interface TrackedEnquiry {
  threadId: string;
  subject: string | null;
  kind: EnquiryKind;
  status: EnquiryStatus;
  /** Who asked: the first outside sender in the thread. */
  customerEmail: string | null;
  firstAskedAt: string;
  /** The newest message from outside, which is what needs an answer. */
  lastInboundAt: string;
  /** The newest message to someone outside, if any. */
  lastReplyAt: string | null;
  /** Calendar days since the last inbound message, when it is unanswered. */
  daysWaiting: number;
  /** Messages from the customer after their first one. */
  followUps: number;
  /** Follow-ups that came after the last reply (or with no reply at all). */
  unansweredFollowUps: number;
  /** Inside addresses the last inbound message was forwarded to, with no reply to the customer. */
  forwardedTo: string[];
}

export interface EnquiryReport {
  generatedAt: string;
  slaDays: number;
  /** Unanswered RFQs and follow-ups, longest wait first. */
  needsReply: TrackedEnquiry[];
  answered: TrackedEnquiry[];
  counts: { rfqs: number; needsReply: number; overdue: number; forwardedOnly: number; unansweredFollowUps: number };
}

const RFQ_WORDS =
  /\b(rfq|quot(e|es|ation|ations)|price(s|d)?|pricing|cost(ing)?|enquir(y|ies)|inquir(y|ies)|request for|moq|samples?|packaging|boxes?|mailers?|cylinders?|tubes?|gift\s*box(es)?|bags?)\b/i;
const QUOTE_ASK = /\b(rfq|quot(e|ation)|price|pricing|cost|enquir|inquir|request for)/i;
const FOLLOW_UP_WORDS =
  /\b(follow(ing)?[\s-]?up|gentle reminder|reminder|any update|kindly update|still waiting|haven'?t heard|have not heard|awaiting your|chasing)\b/i;

const lower = (email: string) => email.trim().toLowerCase();

/**
 * True when an address is the shop's own. Entries may be full addresses
 * ("info@example.com") or domains ("example.com" or "@example.com").
 */
export function isOwnAddress(email: string, ownAddresses: string[]): boolean {
  const address = lower(email);
  const domain = address.split('@')[1] ?? '';
  return ownAddresses.some((own) => {
    const entry = lower(own);
    if (entry.includes('@') && !entry.startsWith('@')) return address === entry;
    return domain === entry.replace(/^@/, '');
  });
}

/** Is this thread a request for quotation, a follow-up on one, or neither? */
export function classifyEnquiry(thread: TrackedThread, ownAddresses: string[]): EnquiryKind {
  const inbound = thread.messages.filter((m) => !isOwnAddress(m.fromEmail, ownAddresses));
  if (!inbound.length) return 'other';
  const text = (m: TrackedMessage) => `${m.subject ?? thread.subject ?? ''}\n${m.bodyText ?? ''}`;
  const first = text(inbound[0]);
  const asksForQuote = QUOTE_ASK.test(first) && RFQ_WORDS.test(first);
  if (asksForQuote) return 'rfq';
  if (inbound.some((m) => FOLLOW_UP_WORDS.test(text(m))) && inbound.some((m) => RFQ_WORDS.test(text(m)))) {
    return 'follow_up';
  }
  return 'other';
}

const toDate = (value: Date | string) => (value instanceof Date ? value : new Date(value));
const DAY_MS = 24 * 60 * 60 * 1000;

/** One thread's state. Null when it has no message from outside. */
export function trackEnquiry(
  thread: TrackedThread,
  ownAddresses: string[],
  now: Date,
  slaDays: number,
): TrackedEnquiry | null {
  const messages = [...thread.messages].sort((a, b) => toDate(a.sentAt).getTime() - toDate(b.sentAt).getTime());
  const isInbound = (m: TrackedMessage) => !isOwnAddress(m.fromEmail, ownAddresses);
  const recipients = (m: TrackedMessage) => [...m.toEmails, ...(m.ccEmails ?? [])].filter(Boolean);
  const reachesOutside = (m: TrackedMessage) => recipients(m).some((r) => !isOwnAddress(r, ownAddresses));

  const inbound = messages.filter(isInbound);
  if (!inbound.length) return null;
  const replies = messages.filter((m) => !isInbound(m) && reachesOutside(m));
  const lastInbound = inbound[inbound.length - 1];
  const lastReply = replies.length ? replies[replies.length - 1] : null;
  const lastInboundAt = toDate(lastInbound.sentAt);
  const answered = !!lastReply && toDate(lastReply.sentAt) >= lastInboundAt;

  const replyCutoff = lastReply ? toDate(lastReply.sentAt).getTime() : -Infinity;
  const followUps = inbound.length - 1;
  const unansweredFollowUps = inbound.slice(1).filter((m) => toDate(m.sentAt).getTime() > replyCutoff).length;

  // Passed on to a colleague after the customer last wrote, with no answer to them.
  const forwardedTo = answered
    ? []
    : [
        ...new Set(
          messages
            .filter((m) => !isInbound(m) && !reachesOutside(m) && toDate(m.sentAt) >= lastInboundAt)
            .flatMap(recipients)
            .map(lower),
        ),
      ];

  const daysWaiting = answered ? 0 : Math.max(0, Math.floor((now.getTime() - lastInboundAt.getTime()) / DAY_MS));
  const status: EnquiryStatus = answered
    ? 'answered'
    : forwardedTo.length
      ? 'forwarded_only'
      : daysWaiting > slaDays
        ? 'overdue'
        : 'waiting';

  return {
    threadId: thread.id,
    subject: thread.subject,
    kind: classifyEnquiry(thread, ownAddresses),
    status,
    customerEmail: lower(inbound[0].fromEmail),
    firstAskedAt: toDate(inbound[0].sentAt).toISOString(),
    lastInboundAt: lastInboundAt.toISOString(),
    lastReplyAt: lastReply ? toDate(lastReply.sentAt).toISOString() : null,
    daysWaiting,
    followUps,
    unansweredFollowUps,
    forwardedTo,
  };
}

/**
 * Every RFQ and follow-up in the threads, with the unanswered ones first.
 * `slaDays` is how long a request may wait before it counts as overdue.
 */
export function trackEnquiries(
  threads: TrackedThread[],
  ownAddresses: string[],
  now: Date = new Date(),
  slaDays = 2,
): EnquiryReport {
  if (!ownAddresses.length) throw new Error('Give at least one of your own addresses or domains');
  const tracked = threads
    .map((thread) => trackEnquiry(thread, ownAddresses, now, slaDays))
    .filter((t): t is TrackedEnquiry => t !== null && t.kind !== 'other');

  const needsReply = tracked
    .filter((t) => t.status !== 'answered')
    .sort((a, b) => b.daysWaiting - a.daysWaiting || a.lastInboundAt.localeCompare(b.lastInboundAt));
  const answered = tracked.filter((t) => t.status === 'answered');

  return {
    generatedAt: now.toISOString(),
    slaDays,
    needsReply,
    answered,
    counts: {
      rfqs: tracked.length,
      needsReply: needsReply.length,
      overdue: needsReply.filter((t) => t.status === 'overdue' || (t.status === 'forwarded_only' && t.daysWaiting > slaDays)).length,
      forwardedOnly: needsReply.filter((t) => t.status === 'forwarded_only').length,
      unansweredFollowUps: tracked.reduce((sum, t) => sum + t.unansweredFollowUps, 0),
    },
  };
}
