import { z } from 'zod';

// Provider IDs can look like addresses. Never infer email from another channel.
export function senderEmail(
  provider: string,
  sender: string,
): string | undefined {
  if (provider !== 'EMAIL_SMTP' && provider !== 'EMAIL_RESEND')
    return undefined;
  return z.email().max(255).safeParse(sender.trim()).data;
}
