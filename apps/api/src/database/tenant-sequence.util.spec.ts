import {
  allocateNextSequence,
  documentYear,
  formatSequenceNumber,
  formatTenantSequenceNumber,
  peekNextSequence,
  renderNumberPattern,
} from './tenant-sequence.util';

const TENANT = 'tenant-1';
// 21:00 UTC on 31 December is 01:00 on 1 January in Dubai.
const NEW_YEAR_IN_DUBAI = new Date('2026-12-31T21:00:00Z');
const LAST_EVENING_IN_DUBAI = new Date('2026-12-31T19:59:00Z');

function managerReturning(...results: unknown[][]) {
  const query = jest.fn();
  for (const r of results) query.mockResolvedValueOnce(r);
  return { query };
}

describe('documentYear', () => {
  it('is the calendar year in Dubai, not UTC', () => {
    expect(documentYear(NEW_YEAR_IN_DUBAI)).toBe(2027);
    expect(documentYear(LAST_EVENING_IN_DUBAI)).toBe(2026);
  });
});

describe('allocateNextSequence', () => {
  it('sends the Dubai year and asks a document sequence to restart yearly', async () => {
    const m = managerReturning([{ current_value: 1, period_year: 2027 }]);
    const got = await allocateNextSequence(
      m as never,
      TENANT,
      'invoice_number',
      NEW_YEAR_IN_DUBAI,
    );
    expect(got).toEqual({ value: 1, year: 2027 });
    const [sql, params] = m.query.mock.calls[0];
    expect(sql).toContain('"period_year" <> EXCLUDED."period_year"');
    expect(sql).toContain(`LIKE '%{Y}%'`);
    expect(params).toEqual([TENANT, 'invoice_number', 2027, true]);
  });

  it('never restarts employee numbers', async () => {
    const m = managerReturning([{ current_value: 13, period_year: 2027 }]);
    await allocateNextSequence(
      m as never,
      TENANT,
      'employee_number',
      NEW_YEAR_IN_DUBAI,
    );
    expect(m.query.mock.calls[0][1][3]).toBe(false);
  });

  it('falls back to the current year when the row carries none', async () => {
    const m = managerReturning([{ current_value: 5 }]);
    const got = await allocateNextSequence(
      m as never,
      TENANT,
      'quote_number',
      NEW_YEAR_IN_DUBAI,
    );
    expect(got).toEqual({ value: 5, year: 2027 });
  });
});

describe('peekNextSequence', () => {
  it('previews 1 on the first day of a new year', async () => {
    const m = managerReturning([
      { current_value: 142, period_year: 2026, number_pattern: null },
    ]);
    await expect(
      peekNextSequence(m as never, TENANT, 'quote_number', NEW_YEAR_IN_DUBAI),
    ).resolves.toEqual({ value: 1, year: 2027 });
  });

  it('keeps counting within the same year', async () => {
    const m = managerReturning([
      { current_value: 142, period_year: 2026, number_pattern: null },
    ]);
    await expect(
      peekNextSequence(
        m as never,
        TENANT,
        'quote_number',
        LAST_EVENING_IN_DUBAI,
      ),
    ).resolves.toEqual({ value: 143, year: 2026 });
  });

  it('keeps counting when the tenant pattern has no year in it', async () => {
    const m = managerReturning([
      { current_value: 7, period_year: 2026, number_pattern: 'INV{N:4}' },
    ]);
    await expect(
      peekNextSequence(m as never, TENANT, 'invoice_number', NEW_YEAR_IN_DUBAI),
    ).resolves.toEqual({ value: 8, year: 2027 });
  });

  it('keeps counting employee numbers and rows from before years were tracked', async () => {
    const employees = managerReturning([
      { current_value: 12, period_year: 2026, number_pattern: null },
    ]);
    await expect(
      peekNextSequence(
        employees as never,
        TENANT,
        'employee_number',
        NEW_YEAR_IN_DUBAI,
      ),
    ).resolves.toEqual({ value: 13, year: 2027 });
    const legacy = managerReturning([
      { current_value: 40, period_year: null, number_pattern: null },
    ]);
    await expect(
      peekNextSequence(
        legacy as never,
        TENANT,
        'quote_number',
        NEW_YEAR_IN_DUBAI,
      ),
    ).resolves.toEqual({ value: 41, year: 2027 });
  });

  it('previews 1 for a sequence never used', async () => {
    const m = managerReturning([]);
    await expect(
      peekNextSequence(m as never, TENANT, 'quote_number', NEW_YEAR_IN_DUBAI),
    ).resolves.toEqual({ value: 1, year: 2027 });
  });
});

describe('formatting', () => {
  it('writes the year the value was allocated in', async () => {
    const m = managerReturning([{ number_pattern: null }]);
    await expect(
      formatTenantSequenceNumber(m as never, TENANT, 'quote_number', 'QT', {
        value: 143,
        year: 2026,
      }),
    ).resolves.toBe('QT-2026-0143');
  });

  it('applies a tenant pattern with the allocated year', async () => {
    const m = managerReturning([{ number_pattern: 'INV/{Y}/{N:5}' }]);
    await expect(
      formatTenantSequenceNumber(m as never, TENANT, 'invoice_number', 'INV', {
        value: 1,
        year: 2027,
      }),
    ).resolves.toBe('INV/2027/00001');
  });

  it('formats a bare value in the current Dubai year', () => {
    expect(formatSequenceNumber('SO', 9, 4, 2027)).toBe('SO-2027-0009');
    expect(renderNumberPattern('{N}', 9, 2027)).toBe('9');
    expect(formatSequenceNumber('SO', 9)).toBe(`SO-${documentYear()}-0009`);
  });
});
