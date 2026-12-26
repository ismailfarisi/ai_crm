import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { WorkOrderDto, WorkOrderOperationDto } from '@saas/shared';
import { AssigneePicker } from './assignee-picker';

const { mutate, state } = vi.hoisted(() => ({ mutate: vi.fn(), state: { can: true } }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: [{ id: 'u1', name: 'Ahmed' }] }) }));
vi.mock('@/hooks/use-work-orders', () => ({ useWorkOrderAction: () => ({ mutate, isPending: false }) }));
vi.mock('@/lib/session-context', () => ({ useCan: () => state.can }));

const wo = { id: 'w1', status: 'IN_PROGRESS', assignee: { id: 'u9', name: 'Left Already' } } as WorkOrderDto;
const op = { id: 'o1', label: 'Die cutting', status: 'PENDING', assignee: null } as WorkOrderOperationDto;

beforeEach(() => {
  state.can = true;
  mutate.mockReset();
});

it('assigns the job, or one step of it', () => {
  render(
    <>
      <AssigneePicker wo={wo} />
      <AssigneePicker wo={wo} op={op} />
    </>,
  );
  // Still shown although no longer in the list.
  expect(screen.getByLabelText('Assigned to')).toHaveValue('u9');
  fireEvent.change(screen.getByLabelText('Assigned to'), { target: { value: '' } });
  expect(mutate).toHaveBeenLastCalledWith({ kind: 'assign', assigneeId: null, operationId: undefined });

  const step = screen.getByLabelText('Die cutting assigned to');
  expect(step).toHaveDisplayValue('Same as the job (Left Already)');
  fireEvent.change(step, { target: { value: 'u1' } });
  expect(mutate).toHaveBeenLastCalledWith({ kind: 'assign', assigneeId: 'u1', operationId: 'o1' });
});

it('only shows the name to someone who cannot change it', () => {
  state.can = false;
  render(<AssigneePicker wo={wo} />);
  expect(screen.getByText('Assigned to Left Already')).toBeInTheDocument();
  expect(screen.queryByRole('combobox')).toBeNull();
});
