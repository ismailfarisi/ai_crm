import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { NotificationPreferencesView } from './notification-preferences-view';

const { view, idle } = vi.hoisted(() => {
  const prefs = {
    approvalChannels: ['BELL'],
    outcomeChannels: ['BELL'],
    quietHoursStart: null,
    quietHoursEnd: null,
    timezone: null,
  };
  return {
    idle: () => ({ mutate: vi.fn(), isPending: false }),
    view: { effective: prefs, own: null, linkedChats: [], canEditOrgDefault: true, orgDefault: { ...prefs, reminderDelayMinutes: 60 } },
  };
});
vi.mock('@/hooks/use-notification-preferences', () => ({
  useNotificationPreferences: () => ({ data: view, isPending: false, isError: false }),
  useSaveOwnNotificationPreferences: idle,
  useResetOwnNotificationPreferences: idle,
  useSaveOrgNotificationDefault: idle,
}));
vi.mock('@/lib/session-context', () => ({ useCan: () => true, useSession: () => ({ can: () => true, check: () => true }) }));

it('lights up only the section with changes, and settles when they are undone', () => {
  render(<NotificationPreferencesView />);
  const own = screen.getByRole('button', { name: 'Save' });
  const org = screen.getByRole('button', { name: 'Save default' });
  expect(own).not.toHaveClass('bg-brand');
  const quiet = screen.getAllByRole('checkbox', { name: /Quiet hours/ })[0]!;
  fireEvent.click(quiet);
  expect(own).toHaveClass('bg-brand');
  expect(org).not.toHaveClass('bg-brand');
  fireEvent.click(quiet);
  expect(own).not.toHaveClass('bg-brand');
});
