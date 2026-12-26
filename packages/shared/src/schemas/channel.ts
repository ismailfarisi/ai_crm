import { z } from 'zod';

export const ChannelProviderEnum = z.enum([
  'WHATSAPP_META',
  'TELEGRAM',
  'SLACK',
  'EMAIL_SMTP',
  'EMAIL_RESEND',
]);
export type ChannelProvider = z.infer<typeof ChannelProviderEnum>;

export const metaWhatsAppConfigSchema = z.object({
  phoneNumberId: z.string().min(1, 'Phone Number ID is required'),
  businessAccountId: z.string().min(1, 'Business Account ID is required'),
  accessToken: z.string().min(1, 'Access Token is required'),
  verifyToken: z.string().min(1, 'Verify Token is required'),
  /**
   * The Meta app's secret, used to check the X-Hub-Signature-256 Meta puts on
   * every webhook. Optional so existing channels keep working; without it (or
   * META_APP_SECRET on the server) customers still get through but staff
   * commands and approvals sent on WhatsApp are refused.
   */
  appSecret: z.string().trim().optional(),
  /**
   * An approved message template for sending a quote, proof or invoice to a
   * customer who last wrote more than 24 hours ago. Its text takes two
   * blanks: {{1}} what is being sent, {{2}} the link.
   */
  documentTemplateName: z.string().trim().max(512).optional(),
  documentTemplateLanguage: z.string().trim().max(15).optional(),
  /** Let the AI ask staff who linked their WhatsApp about production jobs. */
  staffCheckIns: z.boolean().optional(),
  /**
   * An approved template for a job question to staff who last wrote more than 24
   * hours ago. Two blanks: {{1}} the job, {{2}} the question.
   */
  checkInTemplateName: z.string().trim().max(512).optional(),
  checkInTemplateLanguage: z.string().trim().max(15).optional(),
});

export const telegramConfigSchema = z.object({
  botToken: z.string().min(1, 'Bot Token is required'),
  botUsername: z.string().min(1, 'Bot Username is required'),
  /** Let the AI ask staff who linked their Telegram about production jobs. */
  staffCheckIns: z.boolean().optional(),
});

export const emailSmtpConfigSchema = z.object({
  host: z.string().min(1, 'SMTP Host is required'),
  port: z.number().int().positive(),
  secure: z.boolean().default(true),
  user: z.string().min(1, 'SMTP User is required'),
  pass: z.string().min(1, 'SMTP Password is required'),
  fromEmail: z.string().email(),
  fromName: z.string().min(1),
});

export const slackConfigSchema = z.object({
  botToken: z.string().min(1, 'Bot Token is required'),
  signingSecret: z.string().min(1, 'Signing Secret is required'),
});

export const emailResendConfigSchema = z.object({
  apiKey: z.string().min(1, 'Resend API Key is required'),
  fromEmail: z.string().email(),
  fromName: z.string().min(1),
});

export const channelConfigSchema = z.union([
  metaWhatsAppConfigSchema,
  telegramConfigSchema,
  slackConfigSchema,
  emailSmtpConfigSchema,
  emailResendConfigSchema,
]);

export const sendChannelMessageSchema = z.object({
  contactId: z.string().uuid().optional(),
  provider: ChannelProviderEnum,
  recipient: z.string().min(1),
  body: z.string().min(1, 'Message body is required'),
  subject: z.string().optional(),
});

export type MetaWhatsAppConfig = z.infer<typeof metaWhatsAppConfigSchema>;
export type TelegramConfig = z.infer<typeof telegramConfigSchema>;
export type SlackConfig = z.infer<typeof slackConfigSchema>;
export type EmailSmtpConfig = z.infer<typeof emailSmtpConfigSchema>;
export type EmailResendConfig = z.infer<typeof emailResendConfigSchema>;
export type ChannelConfigPayload = z.infer<typeof channelConfigSchema>;
export type SendChannelMessagePayload = z.infer<typeof sendChannelMessageSchema>;

/** A staff member's channel identity, linked via a one-time code so they can send quote-approval commands. */
export interface StaffChannelIdentityDto {
  id: string;
  provider: ChannelProvider;
  /** Masked for display — never the raw phone/telegram-id/email. */
  identifierPreview: string;
  createdAt: string;
}

export interface ChannelLinkCodeDto {
  code: string;
  expiresAt: string;
}
