export interface OutboundPayload {
  recipient: string;
  body: string;
  subject?: string;
  /**
   * Send as an approved template instead of free text (WhatsApp only), for a
   * customer outside the 24-hour window. `body` is still what is recorded.
   */
  template?: { name: string; language: string; parameters: string[] };
  /**
   * One-tap answers, in rows. Telegram shows every row; WhatsApp takes three
   * buttons at most and none with a template, and is sent plain text beyond
   * that. Other channels ignore them, so `body` must make sense alone.
   */
  buttons?: ReplyButton[][];
}

export interface ReplyButton {
  /** Comes back as `buttonId`. Telegram allows 64 bytes. */
  id: string;
  /** WhatsApp allows 20 characters. */
  label: string;
}

/**
 * A file that arrived with a message. Only a reference: the bytes are fetched
 * when a skill needs them, so a photo nobody acts on is never downloaded.
 * Serialisable, so a conversation can carry it between turns.
 */
export interface InboundMedia {
  /** The provider's id for the file, as its download API expects it. */
  id: string;
  mimeType: string;
  filename?: string;
  /** Text sent with the file. `body` already shows it; this is it alone. */
  caption?: string;
}

export interface ParsedWebhookMessage {
  senderIdentifier: string;
  /**
   * What to call the sender when a contact is made for them: their name, a
   * handle, or the channel's word for someone anonymous. Never the bare id.
   */
  senderName?: string;
  /**
   * The sender's first and last name as the channel gives them separately
   * (Telegram), for a new contact's name fields. `senderName` stays the
   * fallback when there is none.
   */
  senderNameParts?: { firstName: string; lastName?: string };
  /**
   * The sender is a chat several people write in (a Telegram group), so the
   * identifier does not name one person. Never linked to or acted on as staff.
   */
  sharedChat?: boolean;
  /** What the inbox shows. For a file, its caption or a placeholder naming it. */
  body: string;
  externalMessageId?: string;
  /** Set when the person tapped a button; `body` is then its label. */
  buttonId?: string;
  rawPayload: Record<string, any>;
  /**
   * The one file a chat command can act on (a receipt, a supplier invoice):
   * the first image or document. Voice notes and videos are not offered.
   */
  media?: InboundMedia;
  /** Native voice note, separate from document skills and generic audio uploads. */
  voiceId?: string;
  /** Every file that came with the message, to be kept and shown in the inbox. */
  files?: InboundMedia[];
}

/**
 * What a driver could establish about who sent a webhook:
 * - `verified`: the provider's signature (or secret header) checked out.
 * - `unsigned`: no secret is configured for this channel yet, so the
 *   delivery cannot be told apart from a forged one. Customer messages are
 *   still taken; staff commands and approval replies are not.
 * - `invalid`: a secret is configured and the request does not match it.
 */
export type WebhookVerification = 'verified' | 'unsigned' | 'invalid';

export interface WebhookVerificationContext {
  /** The channel's own generated secret (`channel_configs.webhookSecret`). */
  webhookSecret: string | null;
  /** Deployment-wide Meta app secret (`META_APP_SECRET`), if set. */
  metaAppSecret?: string;
}

export interface ChannelDriver {
  testConnection(
    credentials: Record<string, any>,
  ): Promise<{ success: boolean; message: string }>;
  sendMessage(
    credentials: Record<string, any>,
    payload: OutboundPayload,
  ): Promise<{ externalId?: string; rawResponse?: any }>;
  parseWebhookPayload(
    credentials: Record<string, any>,
    headers: any,
    body: any,
    rawBody?: Buffer,
  ): Promise<ParsedWebhookMessage | null>;
  /**
   * Providers that deliver several messages in one webhook (Meta batches
   * them per entry and change) implement this; the caller then handles each.
   */
  parseWebhookMessages?(
    credentials: Record<string, any>,
    headers: any,
    body: any,
    rawBody?: Buffer,
  ): Promise<ParsedWebhookMessage[]>;
  /**
   * Providers that sign their webhooks implement this. A driver without it
   * is treated as before (Slack verifies inside `parseWebhookPayload`).
   */
  verifyWebhook?(
    credentials: Record<string, any>,
    headers: any,
    rawBody: Buffer | undefined,
    context: WebhookVerificationContext,
  ): WebhookVerification;
  /** Providers whose webhook is registered via API call (e.g. Telegram's setWebhook) implement this. */
  registerWebhook?(
    credentials: Record<string, any>,
    webhookUrl: string,
    /** Sent back by the provider on every delivery, so it can be checked. */
    secretToken?: string,
  ): Promise<{ success: boolean; message: string }>;
  /** Tells the provider a tap arrived, where it waits to hear (Telegram). */
  acknowledge?(
    credentials: Record<string, any>,
    message: ParsedWebhookMessage,
  ): Promise<void>;
  /** Providers that deliver files by reference implement this. */
  downloadMedia?(
    credentials: Record<string, any>,
    mediaId: string,
    maxBytes: number,
  ): Promise<{ buffer: Buffer; mimeType: string }>;
}
