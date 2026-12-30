/**
 * Protects spreadsheet cells against CSV/Excel formula injection (=, +, -, @, tab, CR)
 * and applies RFC-4180 CSV escaping.
 */
function sanitizeCsvCell(value) {
  if (value === null || value === undefined) {
    return '';
  }
  let str = String(value);
  if (/^[\s]*[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsv(headers, rows) {
  const lines = [headers.map(sanitizeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(sanitizeCsvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

module.exports = {
  sanitizeCsvCell,
  buildCsv
};
