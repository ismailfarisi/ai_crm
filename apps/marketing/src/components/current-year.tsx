'use client';

import { useSyncExternalStore } from 'react';

const never = () => () => {};

/**
 * The year, as the visitor's browser has it. The site is prerendered when it
 * is built, so a year written on the server would stay at the build's year
 * until the next deploy; the browser corrects it as soon as the page loads.
 */
export function CurrentYear({ builtIn }: { builtIn: number }) {
  const year = useSyncExternalStore(
    never,
    () => new Date().getFullYear(),
    () => builtIn,
  );
  return <>{year}</>;
}
