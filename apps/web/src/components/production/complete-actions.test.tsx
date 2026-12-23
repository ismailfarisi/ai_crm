import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { WorkOrderDto } from '@saas/shared';
import {
  CompleteButtons,
  describeCompletion,
  MaterialShortfallNotice,
  shortfallFor,
} from './complete-actions';

const wo = {
  qty: 2000,
  materials: [
    {
      id: 'm1',
      materialId: 'board',
      materialName: 'Greyboard',
      uom: 'SHEET',
      qtyPlanned: 500,
      qtyIssued: 100,
      qtyReturned: 0,
      valueIssued: 0,
      estimatedUnitCost: 0,
    },
  ],
} as unknown as WorkOrderDto;

describe('completing a job with material not issued', () => {
  it('shows the shortfall for the good pieces and offers both ways forward', () => {
    const rows = shortfallFor(wo, '1000');
    expect(rows).toEqual([expect.objectContaining({ required: 250, issued: 100, short: 150 })]);
    const onComplete = vi.fn();
    render(
      <>
        <MaterialShortfallNotice rows={rows} />
        <CompleteButtons rows={rows} onComplete={onComplete} />
      </>,
    );
    expect(screen.getByTestId('material-shortfall').textContent).toContain('Greyboard: 100 of 250 sheet issued (150 short)');
    fireEvent.click(screen.getByText('Issue the rest from stock and complete'));
    expect(onComplete).toHaveBeenLastCalledWith({ backflush: true });
    fireEvent.click(screen.getByText('Complete anyway'));
    expect(onComplete).toHaveBeenLastCalledWith({ acceptShortIssue: true });
  });

  it('offers a plain Complete when everything is on the job', () => {
    const onComplete = vi.fn();
    render(<CompleteButtons rows={shortfallFor(wo, '400')} onComplete={onComplete} />);
    fireEvent.click(screen.getByText('Complete'));
    expect(onComplete).toHaveBeenCalledWith({});
    expect(screen.queryByText('Complete anyway')).toBeNull();
  });

  it('says what completing skipped and issued', () => {
    expect(
      describeCompletion({
        completion: {
          skippedOperations: ['Hand wrap'],
          backflushed: [{ materialName: 'Greyboard', short: 150, uom: 'SHEET' }],
          shortIssue: [],
        },
      } as unknown as WorkOrderDto),
    ).toBe('Issued from stock: 150 sheet Greyboard. Skipped: Hand wrap');
  });
});
