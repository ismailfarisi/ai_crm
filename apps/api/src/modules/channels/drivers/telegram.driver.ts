import { timingSafeEqual } from 'crypto';
import {
  ChannelDriver,
  InboundMedia,
  OutboundPayload,
  ParsedWebhookMessage,
  WebhookVerification,
  WebhookVerificationContext,
} from '../interfaces/channel-driver.interface';

/**
 * Set in a Telegram channel's stored credentials, by the server only, once
 * its webhook has been registered with the channel's secret token. From then
 * on a delivery without the token is refused rather than taken as unsigned.
 */
export const TELEGRAM_SECRET_REGISTERED = 'webhookSecretTokenRegistered';

export class TelegramDriver implements ChannelDriver {
  async testConnection(
    credentials: Record<string, any>,
  ): Promise<{ success: boolean; message: string }> {
    try {
      if (!credentials?.botToken) {
        return { success: false, message: 'Missing botToken in credentials' };
      }
      const res = await fetch(
        `https://api.telegram.org/bot${credentials.botToken}/getMe`,
      );
      const data = await res.json();
      if (data.ok) {
        return {
          success: true,
          message: `Connected to Telegram bot @${data.result.username}`,
        };
      }
      return {
        success: false,
        message: data.description || 'Telegram auth failed',
      };
    } catch (err: any) {
      return {
        success: false,
        message: err.message || 'Failed to connect to Telegram',
      };
    }
  }

  async sendMessage(
    credentials: Record<string, any>,
    payload: OutboundPayload,
  ) {
    if (!credentials?.botToken) {
      throw new Error('Missing botToken in credentials');
    }
    const res = await fetch(
      `https://api.telegram.org/bot${credentials.botToken}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: payload.recipient,
          text: payload.body,
          ...(payload.buttons?.length
            ? {
                reply_markup: {
                  inline_keyboard: payload.buttons.map((row) =>
                    row.map(({ id, label }) => ({
                      text: label,
                      callback_data: id,
                    })),
                  ),
                },
              }
            : {}),
        }),
      },
    );
    const data = await res.json();
    if (!data.ok)
      throw new Error(data.description || 'Failed to send Telegram message');
    return { externalId: String(data.result.message_id), rawResponse: data };
  }

  async registerWebhook(
    credentials: Record<string, any>,
    webhookUrl: string,
    secretToken?: string,
  ): Promise<{ success: boolean; message: string }> {
    if (!credentials?.botToken) {
      return { success: false, message: 'Missing botToken in credentials' };
    }
    try {
      const res = await fetch(
        `https://api.telegram.org/bot${credentials.botToken}/setWebhook`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Telegram sends the token back in X-Telegram-Bot-Api-Secret-Token
          // on every delivery, which is how a forged one is told apart.
          body: JSON.stringify({
            url: webhookUrl,
            ...(secretToken ? { secret_token: secretToken } : {}),
          }),
        },
      );
      const data = await res.json();
      if (!data.ok) {
        return {
          success: false,
          message: data.description || 'Telegram rejected the webhook URL',
        };
      }
      return { success: true, message: 'Telegram webhook registered' };
    } catch (err: any) {
      return {
        success: false,
        message: err.message || 'Failed to register Telegram webhook',
      };
    }
  }

  /**
   * Telegram does not sign the body; it echoes the `secret_token` given to
   * setWebhook in a header. A channel registered before the token existed
   * sends none, and stays `unsigned` until its settings are saved again.
   */
  verifyWebhook(
    credentials: Record<string, any>,
    headers: any,
    _rawBody: Buffer | undefined,
    context: WebhookVerificationContext,
  ): WebhookVerification {
    const header = (headers as Record<string, unknown> | undefined)?.[
      'x-telegram-bot-api-secret-token'
    ];
    if (typeof header === 'string' && header) {
      if (!context.webhookSecret) return 'invalid';
      const a = Buffer.from(context.webhookSecret);
      const b = Buffer.from(header);
      return a.length === b.length && timingSafeEqual(a, b)
        ? 'verified'
        : 'invalid';
    }
    return credentials?.[TELEGRAM_SECRET_REGISTERED] === true
      ? 'invalid'
      : 'unsigned';
  }

  async parseWebhookPayload(
    _credentials: Record<string, any>,
    _headers: any,
    body: any,
  ): Promise<ParsedWebhookMessage | null> {
    if (body?.callback_query) return parseTap(body);
    const msg = body?.message;
    if (!msg?.chat?.id) return null;
    const file = fileOf(msg);
    const text = typeof msg.text === 'string' ? msg.text : '';
    // Neither words nor a file: a join, a pin, a location. Not a message.
    if (!text && !file) return null;
    const caption =
      typeof msg.caption === 'string' && msg.caption.trim()
        ? msg.caption
        : undefined;
    const kept: InboundMedia | undefined = file
      ? { ...file.media, ...(caption ? { caption } : {}) }
      : undefined;
    return {
      senderIdentifier: String(msg.chat.id),
      senderName: telegramSenderName(msg.from ?? msg.chat),
      ...telegramNameParts(msg.from ?? msg.chat),
      // A group, supergroup or channel: anyone in it writes as the chat id.
      ...(isSharedChat(msg.chat) ? { sharedChat: true } : {}),
      body:
        text ||
        caption ||
        (kept?.filename
          ? `[Document: ${kept.filename}]`
          : `[${file?.label ?? 'File'}]`),
      externalMessageId: String(msg.message_id),
      rawPayload: body,
      // Only a picture or a document can be a receipt or an invoice.
      ...(kept && file?.actionable ? { media: kept } : {}),
      // An album arrives as one message per file, each with its own id, so
      // one file here is the whole of it.
      ...(kept &&
      msg.voice &&
      msg.chat.type === 'private' &&
      file?.label === 'Voice message'
        ? { voiceId: kept.id }
        : {}),
      ...(kept ? { files: [kept] } : {}),
    };
  }

  /** Until this is called the button keeps spinning on the person's phone. */
  async acknowledge(
    credentials: Record<string, any>,
    message: ParsedWebhookMessage,
  ): Promise<void> {
    const id = message.rawPayload?.callback_query?.id;
    if (!id || !credentials?.botToken) return;
    await fetch(
      `https://api.telegram.org/bot${credentials.botToken}/answerCallbackQuery`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ callback_query_id: id }),
      },
    );
  }

  /**
   * Two calls: getFile turns the id into a path that is good for an hour,
   * and the path is fetched with the same token. Telegram lets a bot download
   * files of up to 20 MB; a larger one fails at getFile.
   */
  async downloadMedia(
    credentials: Record<string, any>,
    mediaId: string,
    maxBytes: number,
  ): Promise<{ buffer: Buffer; mimeType: string }> {
    if (!credentials?.botToken) {
      throw new Error('Missing botToken in credentials');
    }
    const info = await fetch(
      `https://api.telegram.org/bot${credentials.botToken}/getFile?file_id=${encodeURIComponent(mediaId)}`,
    );
    const data = await info.json();
    const path = data?.result?.file_path as string | undefined;
    if (!data?.ok || !path) {
      throw new Error(data?.description || 'Telegram did not return the file');
    }
    if (Number(data.result.file_size) > maxBytes) {
      throw new Error('The file is too large to read');
    }
    const res = await fetch(
      `https://api.telegram.org/file/bot${credentials.botToken}/${path}`,
    );
    if (!res.ok) {
      throw new Error(`Telegram file download failed (${res.status})`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new Error('The file is too large to read');
    }
    // Telegram serves every file as a plain download, so the type comes
    // from the path; the message that carried the file knows it better.
    const ext = path.split('.').pop()?.toLowerCase() ?? '';
    return {
      buffer,
      mimeType: TYPE_BY_EXTENSION[ext] ?? 'application/octet-stream',
    };
  }
}

/**
 * Whether a Telegram chat is anything but a one-to-one chat with the bot.
 * Group and channel ids are negative; a private chat's id is the user's own.
 */
export function isSharedChat(chat: any): boolean {
  if (typeof chat?.type === 'string') return chat.type !== 'private';
  return Number(chat?.id) < 0;
}

/**
 * A Telegram user's name as they set it, else their @username, else plain
 * "Telegram user". The chat id is a number nobody recognises.
 */
export function telegramSenderName(from: any): string {
  const name = [from?.first_name, from?.last_name]
    .filter((part) => typeof part === 'string' && part.trim())
    .map((part: string) => part.trim())
    .join(' ');
  if (name) return name;
  const username =
    typeof from?.username === 'string' ? from.username.trim() : '';
  return username ? `@${username}` : 'Telegram user';
}

/** First and last name as the user set them, when they set a first name. */
export function telegramNameParts(from: unknown): {
  senderNameParts?: { firstName: string; lastName?: string };
} {
  const part = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const who = (from ?? {}) as { first_name?: unknown; last_name?: unknown };
  const firstName = part(who.first_name);
  if (!firstName) return {};
  const lastName = part(who.last_name);
  return {
    senderNameParts: { firstName, ...(lastName ? { lastName } : {}) },
  };
}

/** A tap on an inline button. It names the message the button hangs under. */
function parseTap(body: any): ParsedWebhookMessage | null {
  const tap = body.callback_query;
  const chat = tap.message?.chat;
  if (!chat?.id || typeof tap.data !== 'string') return null;
  const rows: any[] = tap.message.reply_markup?.inline_keyboard ?? [];
  const pressed = rows.flat().find((b) => b?.callback_data === tap.data);
  return {
    senderIdentifier: String(chat.id),
    senderName: telegramSenderName(tap.from),
    ...telegramNameParts(tap.from),
    ...(isSharedChat(chat) ? { sharedChat: true } : {}),
    body: String(pressed?.text ?? '[Button]'),
    externalMessageId: `tap:${tap.id}`,
    buttonId: tap.data,
    rawPayload: body,
  };
}

const TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

/**
 * The file a Telegram message carries, if any. A photo comes as several
 * sizes of one picture; the last is the largest.
 */
function fileOf(
  msg: any,
): { media: InboundMedia; label: string; actionable: boolean } | null {
  const photo = Array.isArray(msg.photo)
    ? msg.photo[msg.photo.length - 1]
    : null;
  if (photo?.file_id) {
    return {
      media: { id: String(photo.file_id), mimeType: 'image/jpeg' },
      label: 'Image',
      actionable: true,
    };
  }
  const kinds: [string, string, string][] = [
    ['document', 'Document', 'application/octet-stream'],
    ['video', 'Video', 'video/mp4'],
    ['audio', 'Audio', 'audio/mpeg'],
    ['voice', 'Voice message', 'audio/ogg'],
    ['video_note', 'Video', 'video/mp4'],
    ['sticker', 'Sticker', 'image/webp'],
  ];
  for (const [key, label, fallbackType] of kinds) {
    const f = msg[key];
    if (!f?.file_id) continue;
    return {
      media: {
        id: String(f.file_id),
        mimeType: String(f.mime_type || fallbackType)
          .split(';')[0]
          .trim()
          .toLowerCase(),
        ...(f.file_name ? { filename: String(f.file_name) } : {}),
      },
      label,
      actionable: key === 'document',
    };
  }
  return null;
}
