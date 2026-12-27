import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CompanyDetailDto, SessionDto } from '@saas/shared';
import { api } from '@/lib/api/endpoints';
import { can } from '@/lib/access';
import { CompanyView } from './company-view';
import { planText } from './company-status';

const company: CompanyDetailDto = {
  id: 'c1',
  name: 'Vendor One',
  country: 'AE',
  createdAt: '2026-11-01T08:00:00.000Z',
  suspendedAt: null,
  owner: { name: 'Vera Vendor', email: 'vera@example.com', joined: true },
  activeUsers: 1,
  lastSignInAt: null,
  billing: { status: 'TRIALING', planName: null, trialEndsAt: '2099-03-31T20:00:00.000Z' },
  aiCostUsd: 1.5,
  users: [
    { id: 'u1', name: 'Vera Vendor', email: 'vera@example.com', roles: ['Owner'], isActive: true, lastSignInAt: null },
  ],
  plans: [
    {
      id: 'p1', code: 'growth', name: 'Growth', description: null, currency: 'USD', pricePerSeat: 39,
      interval: 'MONTH', trialDays: 14, features: [], purchasable: true,
    },
  ],
  billingEnforced: true,
  billingManagedByProvider: false,
  history: [],
};

const show = (over: Partial<CompanyDetailDto> = {}) => {
  vi.spyOn(api.companies, 'get').mockResolvedValue({ ...company, ...over });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CompanyView id="c1" />
    </QueryClientProvider>,
  );
};

beforeEach(() => vi.restoreAllMocks());

describe('the company page', () => {
  it('asks for a reason before it suspends', async () => {
    const suspend = vi.spyOn(api.companies, 'suspend').mockResolvedValue(undefined);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Suspend' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Suspend company' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Say why');
    expect(suspend).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('Reason'), { target: { value: ' Unpaid ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Suspend company' }));
    await waitFor(() => expect(suspend).toHaveBeenCalledWith('c1', { reason: 'Unpaid' }));
  });

  it('puts a company on a plan', async () => {
    const set = vi.spyOn(api.companies, 'setSubscription').mockResolvedValue(undefined);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('Plan'), { target: { value: 'growth' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    await waitFor(() => expect(set).toHaveBeenCalledWith('c1', { status: 'ACTIVE', planCode: 'growth' }));
  });

  it('leaves a Stripe subscription alone', async () => {
    show({ billingManagedByProvider: true });
    await screen.findByText(/Paid through Stripe/);
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
  });

  it('offers a new invite only while nobody has joined', async () => {
    show({ users: [], activeUsers: 0, owner: { ...company.owner!, joined: false } });
    expect(await screen.findByRole('button', { name: 'New owner invite' })).toBeInTheDocument();
  });
});

it('shows a trial by its last whole day', () => {
  expect(planText(company.billing)).toContain('31');
});

it('opens the admin area to platform admins only, whatever their permissions', () => {
  const session = { user: { roles: [{ slug: 'owner' }] }, permissions: [], isPlatformAdmin: false } as unknown as SessionDto;
  expect(can(session, { platformAdmin: true })).toBe(false);
  expect(can({ ...session, isPlatformAdmin: true }, { platformAdmin: true })).toBe(true);
});
