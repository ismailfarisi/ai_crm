import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { WorkOrderDto } from '@saas/shared';
import {
  CompleteButtons,
  describeCompletion,
  MaterialShortfallNotice,
  shortfallFor,
  CompletionChecks,
  scrappedPieces,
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
    expect(screen.getByTestId('material-shortfall').textContent).toContain('Greyboard: 100 of 250 sheets issued (150 short)');
    fireEvent.click(screen.getByText('Issue the rest from stock and complete'));
    expect(onComplete).toHaveBeenLastCalledWith({ backflush: true });
    fireEvent.click(screen.getByText('Complete anyway'));
    expect(onComplete).toHaveBeenLastCalledWith({ acceptShortIssue: true });
  });

  it('counts pieces made and scrapped, unless told they were never made', () => {
    const onScrapped = vi.fn();
    render(<CompletionChecks wo={wo} goodQty="1900" scrapped onScrappedChange={onScrapped} />);
    const box = screen.getByLabelText(/other 100 were made and scrapped/i) as HTMLInputElement;
    expect(box.checked).toBe(true);
    // All 2,000 used board, so all 500 sheets are owed to the job.
    expect(screen.getByTestId('material-shortfall').textContent).toContain('100 of 500 sheet');
    fireEvent.click(box);
    expect(onScrapped).toHaveBeenCalledWith(false);
    expect(scrappedPieces(wo, '1900', true)).toBe(100);
    expect(scrappedPieces(wo, '1900', false)).toBe(0);
    expect(scrappedPieces(wo, '2100', true)).toBe(0);
  });

  it('names finished operations with no time on them', () => {
    const untimed = {
      ...wo,
      operations: [
        { label: 'Print', status: 'DONE', actualMinutes: 0, estimatedChargedMinutes: 20 },
        { label: 'Glue', status: 'DONE', actualMinutes: 30, estimatedChargedMinutes: 20 },
      ],
    } as unknown as WorkOrderDto;
    render(<CompletionChecks wo={untimed} goodQty="2000" scrapped onScrappedChange={() => {}} />);
    expect(screen.getByTestId('untimed-operations').textContent).toMatch(/^Print has no time/);
    expect(screen.queryByLabelText(/scrapped/)).toBeNull();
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
          untimedOperations: ['Print'],
        },
      } as unknown as WorkOrderDto),
    ).toBe('Issued from stock: 150 sheets Greyboard. Skipped: Hand wrap. No time recorded: Print');
  });
});
