import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { JobFollowUpDto, JobFollowUpsDto } from '@saas/shared';
import { JobFollowUps } from './job-follow-ups';

const { mutate, state } = vi.hoisted(() => ({
  mutate: vi.fn(),
  state: { can: true, data: null as unknown },
}));
vi.mock('@/hooks/use-job-follow-ups', () => ({
  useJobFollowUps: () => ({ data: state.data, isPending: false, isError: false }),
  useJobFollowUpAction: () => ({ mutate, isPending: false }),
}));
vi.mock('@/lib/session-context', () => ({ useCan: () => state.can }));

const row = (over: Partial<JobFollowUpDto>): JobFollowUpDto => ({
  id: 'f1',
  workOrderId: 'w1',
  woNumber: 'WO-1',
  description: 'Gift boxes',
  dueDate: '2027-01-05T00:00:00.000Z',
  status: 'PLANNED',
  question: 'Is the cutting done?',
  askAt: '2027-01-04T06:30:00.000Z',
  reason: 'It should be done by then.',
  edited: false,
  person: 'Ahmed Khan',
  askedAt: null,
  health: null,
  summary: null,
  answeredAt: null,
  likelyFinish: null,
  ...over,
});

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  state.can = true;
  state.data = {
    enabled: true,
    open: [row({ likelyFinish: '2027-01-08' }), row({ id: 'f2', woNumber: 'WO-2', question: null })],
    recent: [
      row({ id: 'f3', woNumber: 'WO-3', status: 'ANSWERED', health: 'BLOCKED', summary: 'The die broke.' }),
      row({ id: 'f4', woNumber: 'WO-4', status: 'NO_REPLY' }),
    ],
  } satisfies JobFollowUpsDto;
  mutate.mockReset();
});

it('shows what is planned and why, and what came back', () => {
  render(<JobFollowUps />);
  const planned = within(screen.getByRole('region', { name: 'Planned' }));
  expect(planned.getByText('Is the cutting done?')).toBeInTheDocument();
  expect(planned.getAllByText('Why: It should be done by then.')).toHaveLength(2);
  expect(planned.getByText(/Likely late/)).toHaveTextContent('5 Jan 2027, may finish 8 Jan 2027');
  const past = within(screen.getByRole('region', { name: 'Past week' }));
  expect(past.getByText('Blocked')).toBeInTheDocument();
  expect(past.getByText('The die broke.')).toBeInTheDocument();
  expect(past.getByText('No reply')).toBeInTheDocument();
});

it('asks now, skips, and moves a question in UAE time', () => {
  render(<JobFollowUps />);
  fireEvent.click(screen.getAllByRole('button', { name: 'Ask now' })[1]);
  expect(mutate).toHaveBeenLastCalledWith({ kind: 'ask', id: 'f2' });
  // Nothing to skip where no question is planned.
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  expect(mutate).toHaveBeenLastCalledWith({ kind: 'skip', id: 'f1' });

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByLabelText('Time (UAE)')).toHaveValue('10:30');
  fireEvent.change(screen.getByLabelText('Time (UAE)'), { target: { value: '14:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(mutate.mock.lastCall![0]).toEqual({
    kind: 'edit',
    id: 'f1',
    input: { question: 'Is the cutting done?', day: '2027-01-04', time: '14:00' },
  });
});

it('only shows the plan to someone who cannot change jobs, and says when it is off', () => {
  state.can = false;
  state.data = { ...(state.data as JobFollowUpsDto), enabled: false };
  render(<JobFollowUps />);
  expect(screen.queryByRole('button', { name: 'Ask now' })).toBeNull();
  expect(screen.getByText(/Nobody is being asked/)).toBeInTheDocument();
});
