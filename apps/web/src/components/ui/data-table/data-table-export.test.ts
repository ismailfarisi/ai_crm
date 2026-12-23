import { describe, it, expect } from 'vitest';
import { formatCSVRow, exportToJSONData, neutraliseFormula } from './data-table-export';

describe('data-table-export', () => {
  it('formats CSV row correctly with escaping', () => {
    const row = { name: 'John "Doe"', email: 'john@example.com', role: 'Admin, Lead' };
    const formatted = formatCSVRow(['name', 'email', 'role'], row);
    expect(formatted).toBe('"John ""Doe""","john@example.com","Admin, Lead"');
  });

  it('serializes JSON data cleanly', () => {
    const data = [{ id: 1, name: 'Alice' }];
    const jsonStr = exportToJSONData(data);
    expect(JSON.parse(jsonStr)).toEqual(data);
  });

  /*
   * A spreadsheet runs a cell starting with = + - or @ as a formula even when
   * it is quoted, so a record named "=HYPERLINK(...)" ran when opened.
   */
  it('makes formula-leading cells text', () => {
    const row = {
      name: '=HYPERLINK("http://x","click")',
      a: '+SUM(A1:A2)',
      b: '-2+3',
      c: '@cmd',
      d: '\t=1+1',
    };
    expect(formatCSVRow(['name', 'a', 'b', 'c', 'd'], row)).toBe(
      `"'=HYPERLINK(""http://x"",""click"")","'+SUM(A1:A2)","'-2+3","'@cmd","'\t=1+1"`,
    );
  });

  it('leaves plain numbers, negative ones included, and ordinary text alone', () => {
    expect(neutraliseFormula('-12.50')).toBe('-12.50');
    expect(neutraliseFormula('+971')).toBe('+971');
    expect(neutraliseFormula('42')).toBe('42');
    expect(neutraliseFormula('Acme = best')).toBe('Acme = best');
    expect(formatCSVRow(['n'], { n: -5 })).toBe('"-5"');
  });
});
