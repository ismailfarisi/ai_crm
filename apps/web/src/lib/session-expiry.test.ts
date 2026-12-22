import { describe, expect, it } from 'vitest';
import { clearAccessCookieHeaders } from './session-expiry';

describe('clearAccessCookieHeaders', () => {
  it('deletes the host-only cookie', () => {
    const [hostOnly] = clearAccessCookieHeaders('localhost:3000');
    expect(hostOnly).toMatch(/^crm_access_token=;/);
    expect(hostOnly).toContain('Max-Age=0');
    expect(hostOnly).not.toContain('Domain=');
  });

  it('also deletes it on every parent domain, where COOKIE_DOMAIN may have put it', () => {
    const headers = clearAccessCookieHeaders('app.example.com');
    expect(headers).toHaveLength(3);
    expect(headers.some((h) => h.endsWith('Domain=.example.com'))).toBe(true);
    expect(headers.some((h) => h.endsWith('Domain=.app.example.com'))).toBe(true);
    expect(headers.some((h) => h.endsWith('Domain=.com'))).toBe(false);
  });

  it('sends no domain deletions for an IP address', () => {
    expect(clearAccessCookieHeaders('127.0.0.1:3000')).toHaveLength(1);
  });
});
