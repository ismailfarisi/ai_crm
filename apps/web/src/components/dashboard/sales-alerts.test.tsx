import { render, screen } from '@testing-library/react';
import { it, expect } from 'vitest';
import { SalesAlerts } from './sales-alerts';

it('links each recommendation to its actual source and explains a forecast', () => {
  const base = { reference: 'A', customer: 'Client', date: '2026-12-21' };
  render(<SalesAlerts alerts={[
    { ...base, id: '1', kind: 'EXPIRING' },
    { ...base, id: '2', kind: 'FOLLOW_UP' },
    { ...base, id: '3', kind: 'PAYMENT_DUE', balance: 80, currency: 'AED' },
    { ...base, id: '4', kind: 'REORDER', product: 'Cartons', intervalDays: 30, purchaseDates: ['2026-11-21'] },
  ]} />);
  expect(screen.getAllByRole('link').map(a => a.getAttribute('href')).sort()).toEqual([
    '/invoices/3','/orders/4','/quotes/1','/quotes/2',
  ]);
  expect(screen.getByText(/Roughly every 30 days/)).toBeTruthy();
  expect(screen.getByText(/80.00 outstanding/)).toBeTruthy();
});

it('distinguishes failed requests from an empty queue', () => {
  const { rerender } = render(<SalesAlerts alerts={null} />);
  expect(screen.getByRole('alert')).toBeTruthy();
  rerender(<SalesAlerts alerts={[]} />);
  expect(screen.getByText('No open sales alerts.')).toBeTruthy();
});
