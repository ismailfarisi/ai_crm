import { senderEmail } from './sender-email';

describe('customer quote email', () => {
  it.each(['WHATSAPP_META', 'TELEGRAM', 'SLACK', 'unknown'])(
    'ignores %s IDs',
    (provider) => {
      expect(senderEmail(provider, 'user@example.com')).toBeUndefined();
      expect(senderEmail(provider, '+971500000000')).toBeUndefined();
    },
  );

  it.each(['EMAIL_SMTP', 'EMAIL_RESEND'])(
    'validates %s senders',
    (provider) => {
      expect(senderEmail(provider, ' sam@example.com ')).toBe(
        'sam@example.com',
      );
      expect(senderEmail(provider, '1234')).toBeUndefined();
    },
  );
});
