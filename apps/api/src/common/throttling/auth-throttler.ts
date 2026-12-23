import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { CREDENTIAL_ROUTE_KEY } from '@/common/decorators';

/** The name of the strict throttler, as used in `@Throttle({ auth: … })`. */
export const AUTH_THROTTLER = 'auth';

/**
 * The metadata key `@Throttle` writes a named limit under. @nestjs/throttler
 * does not export its constants; `auth-throttler.spec.ts` uses the real
 * decorator, so a change in the library fails that test.
 */
const THROTTLER_LIMIT_KEY = `THROTTLER:LIMIT${AUTH_THROTTLER}`;

/**
 * The `auth` throttler's skip. Every named throttler applies to every route
 * unless it skips, so this one skips everything it is not for — but it is for
 * two kinds of route:
 *
 * - routes marked `@CredentialRoute()`, which take the configured login limit;
 * - routes (or controllers) that set their own `auth` limit with
 *   `@Throttle({ auth: … })`, like the public quote and payment links. Skipping
 *   those made their declared limits dead letters.
 */
export function skipAuthThrottler(reflector: Reflector) {
  return (context: ExecutionContext): boolean => {
    const targets = [context.getHandler(), context.getClass()];
    if (reflector.getAllAndOverride<boolean>(CREDENTIAL_ROUTE_KEY, targets)) {
      return false;
    }
    const ownLimit = reflector.getAllAndOverride<unknown>(
      THROTTLER_LIMIT_KEY,
      targets,
    );
    return ownLimit === undefined;
  };
}
