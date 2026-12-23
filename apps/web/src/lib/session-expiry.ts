import { ACCESS_TOKEN_COOKIE } from './api/config';

/** Where `requireSession` sends a browser whose session the API turned down. */
export const SESSION_EXPIRED_ROUTE = '/session-expired';

/**
 * The query flag that lets `/login` through the proxy for someone who still
 * holds an access-token cookie. Without it the proxy sends any cookie-holder
 * on /login back to /dashboard, and a cookie the API no longer accepts
 * (deactivated account, password changed elsewhere) bounced between the two
 * until it expired.
 */
export const EXPIRED_PARAM = 'expired';

/**
 * `Set-Cookie` values that delete the access-token cookie wherever the API may
 * have put it.
 *
 * The API sets it with `COOKIE_DOMAIN` (`.example.com` when the app and the
 * API are on sibling hosts) or host-only when they share an origin, and this
 * server is not told which. A deletion only lands when its domain matches, so
 * one is sent host-only and one for each parent domain of the host. Browsers
 * ignore a deletion for a domain they would never have accepted (a bare TLD,
 * a public suffix), so the extra ones are harmless.
 *
 * The refresh cookie is not here: it is scoped to the API's auth routes, which
 * may be on another host entirely, and the API rejects it for the same reasons
 * it rejected the access token. Signing in again overwrites it.
 */
export function clearAccessCookieHeaders(host: string): string[] {
  const expired = `${ACCESS_TOKEN_COOKIE}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0`;
  const headers = [expired];

  const hostname = host.split(':')[0].toLowerCase();
  const isIpAddress = /^[\d.]+$/.test(hostname) || hostname.includes('[');
  if (isIpAddress) return headers;

  const labels = hostname.split('.');
  // Every parent with at least two labels: a.b.example.com → .b.example.com, .example.com
  for (let i = 0; i <= labels.length - 2; i++) {
    headers.push(`${expired}; Domain=.${labels.slice(i).join('.')}`);
  }
  return headers;
}
