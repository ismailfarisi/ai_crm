import { beforeEach, describe, expect, it, vi } from 'vitest';

const { serverFetchOrNull, redirect } = vi.hoisted(() => ({
  serverFetchOrNull: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));
vi.mock('./api/server', () => ({ serverFetchOrNull }));
vi.mock('next/navigation', () => ({ redirect }));

import { requireSession } from './get-session';

describe('requireSession', () => {
  beforeEach(() => {
    serverFetchOrNull.mockReset();
    redirect.mockClear();
  });

  /* Straight to /login looped: the proxy sends a cookie-holder back to /dashboard. */
  it('sends a rejected session to /session-expired, not straight to /login', async () => {
    serverFetchOrNull.mockResolvedValue(null);
    await expect(requireSession()).rejects.toThrow('NEXT_REDIRECT /session-expired');
  });
});
