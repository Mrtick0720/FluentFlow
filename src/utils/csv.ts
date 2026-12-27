export function toCsv(rows: Array<Array<string | number | undefined>>): string {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const raw = cell === undefined ? '' : String(cell);
          const s = /^[\s]*[=+@-]/.test(raw) ? `'${raw}` : raw;
          return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(','),
    )
    .join('\n');
}

export function downloadFile(filename: string, content: string, mime = 'text/plain'): void {
  // BOM so Excel opens UTF-8 CSV correctly.
  const blob = new Blob(['﻿' + content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
