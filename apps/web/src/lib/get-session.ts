import 'server-only';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import type { SessionDto } from '@saas/shared';
import { serverFetchOrNull } from './api/server';
import { subjectFromSession, type AccessSubject } from './access';
import { SESSION_EXPIRED_ROUTE } from './session-expiry';

/**
 * De-duplicated for the lifetime of one request.
 *
 * The authenticated layout needs the session, and so does every page-level
 * guard beneath it. Without `cache()` a single navigation would hit `/auth/me`
 * two or three times; with it, exactly once.
 */
export const getSession = cache(async (): Promise<SessionDto | null> => {
  return serverFetchOrNull<SessionDto>('/auth/me');
});

/**
 * Loads the session for a server component, or sends the visitor to sign in.
 *
 * Not straight to /login: the visitor may still hold an access-token cookie
 * the API has turned down (deactivated account, password changed elsewhere),
 * and the proxy sends a cookie-holder on /login back to /dashboard — a
 * redirect loop until the cookie expired. `/session-expired` clears the cookie
 * first, then shows /login.
 *
 * Note this cannot silently refresh an expired access token — a server
 * component cannot write cookies. An expired cookie never gets this far:
 * `proxy.ts` sends a request without one to `/continue`, which refreshes in
 * the browser. The client-side refresh in `api/client.ts` covers expiry while
 * the app is open.
 */
export async function requireSession(): Promise<SessionDto> {
  const session = await getSession();

  if (!session) {
    redirect(SESSION_EXPIRED_ROUTE);
  }

  return session;
}

export async function getOptionalSession(): Promise<SessionDto | null> {
  return getSession();
}

/** The current user's permissions and role slugs, for `checkAccess`. */
export async function getAccessSubject(): Promise<AccessSubject> {
  return subjectFromSession(await requireSession());
}
