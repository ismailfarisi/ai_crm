import { fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_WORK_WEEK } from '@saas/shared';
import { expect, it, vi } from 'vitest';
import { WorkWeekCard } from './work-week-card';

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock('@/hooks/use-organization', () => ({ useUpdateOrganization: () => ({ mutate, isPending: false }) }));
vi.mock('@/lib/session-context', () => ({ useCan: () => true }));

it('saves changed days and holidays, and refuses a week that never opens', () => {
  render(<WorkWeekCard workWeek={DEFAULT_WORK_WEEK} />);
  const save = screen.getByRole('button', { name: 'Save working hours' });
  expect(save).toBeDisabled();

  fireEvent.click(screen.getByLabelText('Saturday'));
  fireEvent.change(screen.getByLabelText('Holiday'), { target: { value: '2027-01-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  fireEvent.click(save);
  expect(mutate).toHaveBeenCalledWith({
    workWeek: { days: [1, 2, 3, 4, 5], start: '08:00', end: '19:00', holidays: ['2027-01-01'] },
  });

  fireEvent.change(screen.getByLabelText('Closes'), { target: { value: '07:00' } });
  expect(screen.getByRole('alert')).toHaveTextContent('later than opening');
  expect(save).toBeDisabled();
});
