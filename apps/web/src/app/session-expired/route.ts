import { NextResponse, type NextRequest } from 'next/server';
import { serverFetchOrNull } from '@/lib/api/server';
import { clearAccessCookieHeaders, EXPIRED_PARAM } from '@/lib/session-expiry';
import { DEFAULT_DESTINATION } from '@/components/auth/safe-destination';

/**
 * Where a server component sends someone whose cookie the API turned down.
 *
 * A server component cannot write cookies, so `requireSession` comes here and
 * this clears the access-token cookie before showing the sign-in page. It asks
 * the API first: anyone can link to this route, and a session that is still
 * good must not be signed out by following a link.
 */
export async function GET(request: NextRequest) {
  const session = await serverFetchOrNull('/auth/me');

  if (session) {
    return NextResponse.redirect(new URL(DEFAULT_DESTINATION, request.url));
  }

  const loginUrl = new URL('/login', request.url);
  loginUrl.searchParams.set(EXPIRED_PARAM, '1');
  const response = NextResponse.redirect(loginUrl);
  for (const header of clearAccessCookieHeaders(request.nextUrl.host)) {
    response.headers.append('Set-Cookie', header);
  }
  return response;
}
