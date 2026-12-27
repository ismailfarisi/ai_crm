import { Injectable, Optional } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { DEFAULT_APP_SECRET } from '@/config/configuration';

const keyFrom = (secret: string) =>
  Buffer.from(secret.padEnd(32, '0').slice(0, 32));

const DEFAULT_KEY = keyFrom(DEFAULT_APP_SECRET);

@Injectable()
export class ChannelCryptoService {
  private readonly key: Buffer;

  constructor(@Optional() secretKey?: string) {
    this.key = keyFrom(
      secretKey || process.env.APP_SECRET || DEFAULT_APP_SECRET,
    );
  }

  encrypt(data: Record<string, any>): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const jsonStr = JSON.stringify(data);
    let encrypted = cipher.update(jsonStr, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag().toString('hex');
    return `${iv.toString('hex')}:${authTag}:${encrypted}`;
  }

  /** Also reads what was saved before a private APP_SECRET was set. */
  decrypt<T = Record<string, any>>(encryptedStr: string): T {
    try {
      return this.open<T>(encryptedStr, this.key);
    } catch (err) {
      try {
        return this.open<T>(encryptedStr, DEFAULT_KEY);
      } catch {
        throw err;
      }
    }
  }

  /** The same data under the private key, or null when it needs no change. */
  reencrypt(encryptedStr: string): string | null {
    if (this.key.equals(DEFAULT_KEY)) return null;
    try {
      return this.encrypt(this.open(encryptedStr, DEFAULT_KEY));
    } catch {
      return null; // Already under another key.
    }
  }

  private open<T>(encryptedStr: string, key: Buffer): T {
    const [ivHex, authTagHex, encryptedText] = encryptedStr.split(':');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
    let decrypted = decipher.update(encryptedText, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return JSON.parse(decrypted) as T;
  }
}
