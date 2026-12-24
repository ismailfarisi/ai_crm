import { describe, expect, it } from 'vitest';
import { DEFAULT_QUOTING_PLAYBOOK } from '@saas/shared';
import { parsePlaybookFile, splitList } from './quoting-playbook-view';

describe('splitList', () => {
  it('splits on commas and new lines and drops blanks', () => {
    expect(splitList('PU leather, rigid board\n\n  foam ,')).toEqual(['PU leather', 'rigid board', 'foam']);
  });
});

describe('parsePlaybookFile', () => {
  it('takes a whole playbook file', () => {
    const result = parsePlaybookFile(JSON.stringify(DEFAULT_QUOTING_PLAYBOOK), true);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Object.keys(result.payload).sort()).toEqual(
        ['benchmarks', 'boughtInParts', 'enquiries', 'houseRules', 'replyTerms'],
      );
      expect(result.dropped).toEqual([]);
    }
  });

  it('takes one section on its own', () => {
    const result = parsePlaybookFile(
      JSON.stringify({ enquiries: { ownAddresses: ['Example.com'], slaDays: 3 } }),
      true,
    );
    expect(result).toEqual({
      ok: true,
      // A file from before the RFQ drafting switch gets it on, like a saved playbook.
      payload: { enquiries: { ownAddresses: ['example.com'], slaDays: 3, autoDraft: true } },
      dropped: [],
    });
  });

  it('leaves costs out for someone who cannot see them', () => {
    const result = parsePlaybookFile(JSON.stringify(DEFAULT_QUOTING_PLAYBOOK), false);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.boughtInParts).toBeUndefined();
      expect(result.payload.benchmarks).toBeUndefined();
      expect(result.dropped).toEqual(['bought-in parts', 'past prices']);
    }
  });

  it('refuses a file with only cost sections for someone who cannot see costs', () => {
    const result = parsePlaybookFile(JSON.stringify({ benchmarks: [] }), false);
    expect(result.ok).toBe(false);
  });

  it('refuses broken JSON and bad values', () => {
    expect(parsePlaybookFile('{', true)).toEqual({ ok: false, error: 'The file is not valid JSON.' });
    const bad = parsePlaybookFile(JSON.stringify({ enquiries: { ownAddresses: [], slaDays: 99 } }), true);
    expect(bad.ok).toBe(false);
  });
});
