import { createHmac, timingSafeEqual } from 'crypto';
import {
  ChannelDriver,
  InboundMedia,
  OutboundPayload,
  ParsedWebhookMessage,
  WebhookVerification,
  WebhookVerificationContext,
} from '../interfaces/channel-driver.interface';

const FILE_KINDS = ['image', 'document', 'video', 'audio', 'sticker'] as const;
const PLACEHOLDER: Record<(typeof FILE_KINDS)[number], string> = {
  image: 'Image',
  document: 'Document',
  video: 'Video',
  audio: 'Voice message',
  sticker: 'Sticker',
};

/** WhatsApp's limit for the text above reply buttons; plain text takes 4096. */
const INTERACTIVE_BODY_MAX = 1024;

export class MetaWhatsAppDriver implements ChannelDriver {
  async testConnection(
    credentials: Record<string, any>,
  ): Promise<{ success: boolean; message: string }> {
    try {
      if (!credentials?.phoneNumberId || !credentials?.accessToken) {
        return {
          success: false,
          message: 'Missing phoneNumberId or accessToken in credentials',
        };
      }
      const res = await fetch(
        `https://graph.facebook.com/v19.0/${credentials.phoneNumberId}`,
        {
          headers: { Authorization: `Bearer ${credentials.accessToken}` },
        },
      );
      const data = await res.json();
      if (data.id) {
        return {
          success: true,
          message: `Connected Meta WhatsApp Phone ID ${data.display_phone_number || data.id}`,
        };
      }
      return {
        success: false,
        message: data.error?.message || 'Meta WhatsApp auth failed',
      };
    } catch (err: any) {
      return {
        success: false,
        message: err.message || 'Failed to connect to Meta WhatsApp',
      };
    }
  }

  async sendMessage(
    credentials: Record<string, any>,
    payload: OutboundPayload,
  ) {
    if (!credentials?.phoneNumberId || !credentials?.accessToken) {
      throw new Error('Missing phoneNumberId or accessToken in credentials');
    }
    const buttons = payload.buttons?.flat() ?? [];
    const tappable =
      buttons.length > 0 &&
      buttons.length <= 3 &&
      payload.body.length <= INTERACTIVE_BODY_MAX;
    const res = await fetch(
      `https://graph.facebook.com/v19.0/${credentials.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credentials.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: payload.recipient,
          ...(payload.template
            ? {
                type: 'template',
                template: {
                  name: payload.template.name,
                  language: { code: payload.template.language },
                  components: [
                    {
                      type: 'body',
                      parameters: payload.template.parameters.map((text) => ({
                        type: 'text',
                        text,
                      })),
                    },
                  ],
                },
              }
            : tappable
              ? {
                  type: 'interactive',
                  interactive: {
                    type: 'button',
                    body: { text: payload.body },
                    action: {
                      buttons: buttons.map(({ id, label }) => ({
                        type: 'reply',
                        reply: { id, title: label },
                      })),
                    },
                  },
                }
              : { type: 'text', text: { body: payload.body } }),
        }),
      },
    );
    const data = await res.json();
    if (data.error)
      throw new Error(data.error.message || 'Failed to send WhatsApp message');
    return { externalId: data.messages?.[0]?.id, rawResponse: data };
  }

  /**
   * Meta signs every delivery: `X-Hub-Signature-256: sha256=<hex>`, the
   * HMAC-SHA256 of the raw body keyed with the Meta app secret. The secret is
   * the channel's own `appSecret`, else the deployment's `META_APP_SECRET`.
   * Without either the delivery is `unsigned`, not rejected, so a channel set
   * up before the secret existed keeps receiving customer messages.
   */
  verifyWebhook(
    credentials: Record<string, any>,
    headers: any,
    rawBody: Buffer | undefined,
    context: WebhookVerificationContext,
  ): WebhookVerification {
    const appSecret =
      (typeof credentials?.appSecret === 'string' && credentials.appSecret) ||
      context.metaAppSecret;
    if (!appSecret) return 'unsigned';
    const header = (headers as Record<string, unknown> | undefined)?.[
      'x-hub-signature-256'
    ];
    if (typeof header !== 'string' || !rawBody) return 'invalid';
    const expected = `sha256=${createHmac('sha256', appSecret)
      .update(rawBody)
      .digest('hex')}`;
    const a = Buffer.from(expected);
    const b = Buffer.from(header.trim().toLowerCase());
    return a.length === b.length && timingSafeEqual(a, b)
      ? 'verified'
      : 'invalid';
  }

  async parseWebhookPayload(
    credentials: Record<string, any>,
    headers: any,
    body: any,
  ): Promise<ParsedWebhookMessage | null> {
    const [first] = await this.parseWebhookMessages(credentials, headers, body);
    return first ?? null;
  }

  /**
   * Meta batches: one delivery can carry several entries, each with several
   * changes, each with several messages. Every one is returned, in order;
   * each keeps its own id, so each is deduplicated on its own.
   */
  async parseWebhookMessages(
    _credentials: Record<string, any>,
    _headers: any,
    body: any,
  ): Promise<ParsedWebhookMessage[]> {
    const parsed: ParsedWebhookMessage[] = [];
    const entries: any[] = Array.isArray(body?.entry) ? body.entry : [];
    for (const entry of entries) {
      const changes: any[] = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const messages: any[] = Array.isArray(change?.value?.messages)
          ? change.value.messages
          : [];
        // The sender's WhatsApp profile name travels beside the messages,
        // keyed by their WhatsApp id.
        const listed = (change?.value as { contacts?: unknown } | undefined)
          ?.contacts;
        const contacts: WhatsAppProfileContact[] = Array.isArray(listed)
          ? (listed as WhatsAppProfileContact[])
          : [];
        const profileName = (from: string): string | undefined => {
          const hit =
            contacts.find((c) => String(c?.wa_id) === from) ??
            (contacts.length === 1 ? contacts[0] : undefined);
          const name = hit?.profile?.name;
          return typeof name === 'string' && name.trim()
            ? name.trim()
            : undefined;
        };
        for (const msg of messages) {
          if (msg?.from) {
            const name = profileName(String(msg.from));
            parsed.push({
              ...this.parseMessage(msg, body),
              ...(name ? { senderName: name } : {}),
            });
          }
        }
      }
    }
    return parsed;
  }

  private parseMessage(msg: any, body: any): ParsedWebhookMessage {
    // WhatsApp carries one file per message; an album arrives as several
    // messages, each with its own id.
    const kind = FILE_KINDS.find((k) => k === msg.type);
    const file = kind ? msg[kind] : null;
    const kept: InboundMedia | undefined =
      file?.id && file?.mime_type
        ? {
            id: String(file.id),
            mimeType: String(file.mime_type).split(';')[0].trim().toLowerCase(),
            ...(file.filename ? { filename: String(file.filename) } : {}),
            ...(file.caption ? { caption: String(file.caption) } : {}),
          }
        : undefined;
    // Only a picture or a document can be a receipt or an invoice.
    const media = kind === 'image' || kind === 'document' ? kept : undefined;
    const tapped = msg.interactive?.button_reply;
    return {
      senderIdentifier: String(msg.from),
      ...(tapped?.id ? { buttonId: String(tapped.id) } : {}),
      body:
        msg.text?.body ||
        tapped?.title ||
        // A quick-reply button that is part of an approved template.
        msg.button?.text ||
        kept?.caption ||
        (kept
          ? kept.filename
            ? `[Document: ${kept.filename}]`
            : `[${PLACEHOLDER[kind!]}]`
          : '[Media/Unsupported Content]'),
      externalMessageId: String(msg.id),
      rawPayload: body,
      ...(media ? { media } : {}),
      ...(kept &&
      kind === 'audio' &&
      file.voice !== false &&
      kept?.mimeType === 'audio/ogg'
        ? { voiceId: kept.id }
        : {}),
      ...(kept ? { files: [kept] } : {}),
    };
  }

  /**
   * Two calls: the media id resolves to a short-lived URL, and that URL needs
   * the same token. Meta keeps the file for 30 days, so a confirmation that
   * arrives later can still fetch it.
   */
  async downloadMedia(
    credentials: Record<string, any>,
    mediaId: string,
    maxBytes: number,
  ): Promise<{ buffer: Buffer; mimeType: string }> {
    if (!credentials?.accessToken) {
      throw new Error('Missing accessToken in credentials');
    }
    const auth = { Authorization: `Bearer ${credentials.accessToken}` };
    const meta = await fetch(
      `https://graph.facebook.com/v19.0/${encodeURIComponent(mediaId)}`,
      { headers: auth },
    );
    const info = await meta.json();
    if (!meta.ok || !info?.url) {
      throw new Error(
        info?.error?.message || 'WhatsApp did not return the file',
      );
    }
    if (Number(info.file_size) > maxBytes) {
      throw new Error('The file is too large to read');
    }
    const res = await fetch(String(info.url), { headers: auth });
    if (!res.ok)
      throw new Error(`WhatsApp file download failed (${res.status})`);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > maxBytes)
      throw new Error('The file is too large to read');
    return {
      buffer,
      mimeType: String(info.mime_type || res.headers.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase(),
    };
  }
}

/** One entry of a webhook's `contacts`: who sent the messages beside it. */
interface WhatsAppProfileContact {
  wa_id?: unknown;
  profile?: { name?: unknown };
}
