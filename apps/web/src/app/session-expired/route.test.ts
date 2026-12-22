import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { serverFetchOrNull } = vi.hoisted(() => ({ serverFetchOrNull: vi.fn() }));
vi.mock('@/lib/api/server', () => ({ serverFetchOrNull }));

import { GET } from './route';

const request = () => new NextRequest(new URL('https://app.example.com/session-expired'));

describe('GET /session-expired', () => {
  beforeEach(() => serverFetchOrNull.mockReset());

  it('clears the rejected cookie and shows /login with the expired flag', async () => {
    serverFetchOrNull.mockResolvedValue(null);

    const response = await GET(request());

    const location = new URL(response.headers.get('location') ?? '');
    expect(location.pathname).toBe('/login');
    expect(location.searchParams.get('expired')).toBe('1');
    const cleared = response.headers.getSetCookie();
    expect(cleared.length).toBeGreaterThan(0);
    expect(cleared.every((c) => c.startsWith('crm_access_token=;'))).toBe(true);
  });

  it('signs nobody out when the session is still good', async () => {
    serverFetchOrNull.mockResolvedValue({ user: { id: 'u1' } });

    const response = await GET(request());

    expect(new URL(response.headers.get('location') ?? '').pathname).toBe('/dashboard');
    expect(response.headers.getSetCookie()).toHaveLength(0);
  });
});
