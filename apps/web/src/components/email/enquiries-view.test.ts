import { describe, expect, it } from 'vitest';
import { waitingLabel } from './enquiries-view';

describe('waitingLabel', () => {
  it('reads as days', () => {
    expect(waitingLabel(0)).toBe('Today');
    expect(waitingLabel(1)).toBe('1 day');
    expect(waitingLabel(4)).toBe('4 days');
  });
});
