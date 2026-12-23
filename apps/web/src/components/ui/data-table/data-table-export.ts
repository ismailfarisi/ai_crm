/**
 * A spreadsheet runs a cell that starts with = + - or @ (or a tab or carriage
 * return) as a formula, even inside quotes, so a contact named
 * `=HYPERLINK(...)` would run when the export is opened. A leading `'` makes
 * it text. A plain number such as -12.50 can't be a formula and is left alone.
 */
export function neutraliseFormula(value: string): string {
  if (!/^[=+\-@\t\r]/.test(value)) return value;
  if (/^[+-]?\d+(\.\d+)?$/.test(value)) return value;
  return `'${value}`;
}

function csvCell(value: string): string {
  return `"${neutraliseFormula(value).replace(/"/g, '""')}"`;
}

export function formatCSVRow(keys: string[], row: Record<string, any>): string {
  return keys
    .map((key) => {
      const val = row[key] ?? '';
      const stringVal = typeof val === 'object' ? JSON.stringify(val) : String(val);
      return csvCell(stringVal);
    })
    .join(',');
}

export function exportToJSONData<T>(data: T[]): string {
  return JSON.stringify(data, null, 2);
}

export function downloadFile(content: string, filename: string, mimeType: string) {
  if (typeof window === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function exportToCSV<T extends Record<string, any>>(data: T[], filename = 'export.csv') {
  if (!data || data.length === 0) return;
  const keys = Object.keys(data[0]);
  const headerRow = keys.map(csvCell).join(',');
  const dataRows = data.map((row) => formatCSVRow(keys, row));
  const csvContent = [headerRow, ...dataRows].join('\n');
  downloadFile(csvContent, filename, 'text/csv;charset=utf-8;');
}

export function exportToJSON<T>(data: T[], filename = 'export.json') {
  const jsonContent = exportToJSONData(data);
  downloadFile(jsonContent, filename, 'application/json');
}
