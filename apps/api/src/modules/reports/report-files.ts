import { counted, dateWords, MONTHS, reportWord, rupees, type ReportColumn, type ReportResult, type ReportRow } from '@newwin/contracts';
import { LOGO_GOLD_URI } from '@newwin/documents';
import ExcelJS from 'exceljs';
import { safeCell } from '../../common/sheet';
import type { PaperCompany } from '../organization/company.service';
import { D } from './report-parts';

export interface FileMeta {
  generatedBy: string;
  generatedAt: Date;
  final: boolean;
  company: Pick<PaperCompany, 'address'>;
}

const NAME = 'NEWWIN Microfinance';
/** A table with more columns than this is printed on its side. */
const PORTRAIT_COLUMNS = 7;
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Text inside a CSS string: only plain letters, digits and spaces stay as they are. */
const css = (v: string) => v.replace(/[^\p{L}\p{M}\p{N} ,.:()-]/gu, (c) => `\\${c.codePointAt(0)!.toString(16)} `);
/** 1,02,300.50 without a sign for rupees, always with paise so that a column lines up. Works on the text. */
const amount = (v: unknown) => {
  const s = D(v).toFixed(2);
  return `${s.startsWith('-') ? '-' : ''}${rupees(s.replace('-', '').slice(0, -3)).slice(1)}${s.slice(-3)}`;
};
const stamp = (d: Date) => {
  const at = new Date(d.getTime() + 330 * 60_000).toISOString();
  return `${dateWords(at.slice(0, 10))}, ${at.slice(11, 16)}`;
};
const isNumber = (c: ReportColumn) => c.type === 'money' || c.type === 'int';
const shown = (c: ReportColumn, v: ReportRow[string] | undefined): string => {
  if (v === null || v === undefined || v === '') return '';
  if (c.type === 'money') return amount(v);
  if (c.type === 'date') return dateWords(String(v));
  if (c.type === 'month') return `${MONTHS[Number(String(v).slice(5, 7)) - 1]} ${String(v).slice(0, 4)}`;
  return c.code ? reportWord(String(v)) : String(v);
};

/** The principal check, line by line, for the file. */
const checkLines = (r: ReportResult): [string, string][] => {
  const rc = r.reconciliation;
  return rc
    ? [
        ['Principal at the start', rc.opening_principal], ['Loans given (added)', rc.disbursed], ['Loans taken back (less)', rc.disbursement_reversals], ['Principal collected (less)', rc.principal_collected], ['Principal of wrong entries (added)', rc.principal_reversed],
        ['Principal waived (less)', rc.waived], ['Principal written off (less)', rc.written_off], ['Principal at the end', rc.closing_principal], [`Principal in the loan accounts on ${dateWords(r.range.to)}`, rc.ledger_closing_principal], ['Difference', rc.difference],
      ]
    : [];
};

/** C-30 PDF, on A4: gold logo, name, address, the filters in words, page numbers, who printed it and when. The heading row comes again on every page. */
export function reportHtml(r: ReportResult, meta: FileMeta): string {
  const n = r.columns.length;
  const size = n <= PORTRAIT_COLUMNS ? 9 : n <= 11 ? 8 : 7;
  const rc = r.reconciliation;
  const cls = (c: ReportColumn) => (isNumber(c) ? ' class="n"' : c.type === 'date' || c.type === 'month' ? ' class="d"' : '');
  const total = r.columns.some((c) => c.sum) && r.rows.length > 0;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(r.title)}</title><style>
@page { size: A4 ${n <= PORTRAIT_COLUMNS ? 'portrait' : 'landscape'}; margin: 12mm 10mm 15mm 10mm;
  @bottom-left { content: "${css(`${r.title}. Printed by ${meta.generatedBy} on ${stamp(meta.generatedAt)}`)}"; font: 7.5pt "Noto Sans", sans-serif; color: #57534e; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 7.5pt "Noto Sans", sans-serif; color: #57534e; }
  ${meta.final ? '' : '@top-center { content: "DRAFT - NOT FINAL"; font: bold 9pt "Noto Sans", sans-serif; color: #b42318; }'} }
* { box-sizing: border-box; }
body { margin: 0; font: ${size}pt/1.35 "Noto Sans", "Noto Sans Tamil", Arial, sans-serif; color: #1c1917; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.head { display: flex; align-items: center; gap: 4mm; border-bottom: 0.5mm solid #8a6516; padding-bottom: 3mm; margin-bottom: 4mm; }
.head img { width: 17mm; height: 17mm; } .name { font-size: 15pt; font-weight: bold; color: #5a0b1b; line-height: 1.2; } .address { font-size: 8.5pt; color: #57534e; white-space: pre-line; }
h1 { font-size: 13pt; margin: 0 0 1mm; } .filters { font-size: 8.5pt; color: #57534e; margin: 0 0 3mm; } .filters b { color: #1c1917; font-weight: 600; } .filters span { white-space: nowrap; margin-right: 4mm; }
.figures { display: flex; flex-wrap: wrap; gap: 3mm; margin-bottom: 4mm; } .figures div { flex: 1; border: 0.25mm solid #e7e3dc; border-top: 0.6mm solid #7a1026; padding: 1.5mm 2.5mm; } .figures span { display: block; font-size: 8pt; color: #57534e; } .figures b { font-size: 12pt; white-space: nowrap; }
table { width: 100%; border-collapse: collapse; } thead { display: table-header-group; } tr { break-inside: avoid; }
th, td { border-bottom: 0.2mm solid #e7e3dc; padding: 1mm 1.2mm; text-align: left; vertical-align: top; overflow-wrap: break-word; } td { overflow-wrap: anywhere; }
th { background: #f7eef0; color: #5a0b1b; border-bottom: 0.4mm solid #7a1026; vertical-align: bottom; hyphens: manual; }
.n { text-align: right; font-variant-numeric: tabular-nums; } td.n, .d { white-space: nowrap; }
.total td { border-top: 0.5mm solid #7a1026; border-bottom: 0.5mm solid #7a1026; font-weight: bold; background: #faf6ea; }
.more { display: flex; gap: 6mm; margin-top: 4mm; font-size: 8.5pt; break-inside: avoid; } .more table { width: auto; min-width: 75mm; } .more h2 { font-size: 9.5pt; margin: 0 0 1mm; }
.bad { color: #b42318; font-weight: bold; } .notes { margin-top: 3mm; font-size: 8pt; color: #57534e; } .notes p { margin: 0 0 1mm; }
.draft { position: fixed; top: 40%; left: 15%; font-size: 72pt; color: rgba(180,35,24,0.12); transform: rotate(-20deg); }
</style></head><body>
${meta.final ? '' : '<div class="draft">DRAFT</div>'}
<div class="head"><img alt="" src="${LOGO_GOLD_URI}"><div><div class="name">${NAME}</div>${meta.company.address ? `<div class="address">${esc(meta.company.address)}</div>` : ''}</div></div>
<h1>${esc(r.title)}</h1>
<p class="filters">${r.filter_words.map(([k, v]) => `<span>${esc(k)}: <b>${esc(v)}</b></span> `).join('')}</p>
${rc && !rc.matches ? `<p class="bad">The principal does not match the loan accounts. Difference ${esc(rupees(rc.difference))}.</p>` : ''}
<div class="figures">${r.figures.map((f) => `<div><span>${esc(f.label)}</span><b>${esc(f.type === 'money' ? rupees(f.value) : f.value)}</b></div>`).join('')}</div>
${r.rows.length ? `<table><thead><tr>${r.columns.map((c) => `<th${isNumber(c) ? ' class="n"' : ''}>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>
${r.rows.map((x) => `<tr>${r.columns.map((c) => `<td${cls(c)}>${esc(shown(c, x[c.key]))}</td>`).join('')}</tr>`).join('\n')}
${total ? `<tr class="total">${r.columns.map((c, i) => `<td${cls(c)}>${c.sum ? esc(shown(c, r.column_totals[c.key])) : i === 0 ? 'Total' : ''}</td>`).join('')}</tr>` : ''}
</tbody></table>` : '<p>Nothing to show for these filters.</p>'}
<div class="more"><div>${counted(r.row_count, 'row')}${Object.keys(r.total_labels).length ? `<table>${Object.entries(r.total_labels).map(([k, label]) => `<tr><td>${esc(label)}</td><td class="n">${esc(typeof r.totals[k] === 'number' ? r.totals[k] : amount(r.totals[k]))}</td></tr>`).join('')}</table>` : ''}</div>
${rc ? `<div><h2>Principal check</h2><table>${checkLines(r).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${esc(amount(v))}</td></tr>`).join('')}</table>${rc.matches ? 'It matches.' : '<span class="bad">It does not match.</span>'}</div>` : ''}</div>
<div class="notes">${r.notes.map((x) => `<p>${esc(x)}</p>`).join('')}</div>
</body></html>`;
}

const FORMATS: Partial<Record<ReportColumn['type'], string>> = { money: '#,##,##0.00', date: 'dd mmm yyyy', month: 'mmm yyyy' };
const WIDTHS: Record<ReportColumn['type'], number> = { money: 15, date: 13, month: 11, int: 11, text: 22 };

/** C-30 Excel: numbers as numbers, dates as dates, the heading stays in view, the total row is a formula. Text can never run as one. */
export async function reportXlsx(r: ReportResult, meta: FileMeta): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = NAME;
  wb.created = meta.generatedAt;
  wb.calcProperties.fullCalcOnLoad = true;
  const data = wb.addWorksheet(meta.final ? 'Data' : 'Data (DRAFT)', { views: [{ state: 'frozen', ySplit: 1 }], pageSetup: { paperSize: 9, orientation: r.columns.length <= PORTRAIT_COLUMNS ? 'portrait' : 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:1' } });
  data.columns = r.columns.map((c) => ({ header: c.label, key: c.key, width: Math.max(WIDTHS[c.type], c.label.length + 2), style: FORMATS[c.type] ? { numFmt: FORMATS[c.type]! } : {} }));
  data.getRow(1).font = { bold: true };
  const cell = (c: ReportColumn, v: ReportRow[string] | undefined) => {
    if (v === null || v === undefined || v === '') return null;
    if (isNumber(c)) return Number(v);
    if (c.type === 'date' || c.type === 'month') return new Date(`${`${String(v)}-01`.slice(0, 10)}T00:00:00Z`);
    return safeCell(shown(c, v));
  };
  for (const x of r.rows) data.addRow(r.columns.map((c) => cell(c, x[c.key])));
  if (r.rows.length && r.columns.some((c) => c.sum)) {
    const last = r.rows.length + 1;
    const row = data.addRow(r.columns.map((c, i) => {
      const at = data.getColumn(i + 1).letter;
      return c.sum ? { formula: `SUM(${at}2:${at}${last})`, result: Number(r.column_totals[c.key]) } : i === 0 ? 'Total' : null;
    }));
    row.font = { bold: true };
    row.border = { top: { style: 'thin' } };
  }
  const f = wb.addWorksheet('Filters');
  f.columns = [{ header: 'Item', key: 'k', width: 44 }, { header: 'Value', key: 'v', width: 40 }];
  f.getRow(1).font = { bold: true };
  const add = (k: string, v: string | number) => f.addRow({ k: safeCell(k), v: typeof v === 'number' ? v : safeCell(v) });
  const addSum = (k: string, v: string | number) => { const row = add(k, Number(v)); if (typeof v === 'string') row.getCell('v').numFmt = FORMATS.money!; };
  add('Company', NAME);
  if (meta.company.address) add('Address', meta.company.address);
  add('Report', r.title);
  add('Status', meta.final ? 'Final' : 'DRAFT - not final');
  for (const [k, v] of r.filter_words) add(k, v);
  add('Rows', r.row_count);
  if (Object.keys(r.total_labels).length) for (const [k, label] of Object.entries(r.total_labels)) addSum(label, r.totals[k]!);
  else for (const x of r.figures) addSum(x.label, x.value);
  for (const [k, v] of checkLines(r)) addSum(k, v);
  if (r.reconciliation) add('Principal check', r.reconciliation.matches ? 'It matches' : 'IT DOES NOT MATCH');
  add('Printed by', meta.generatedBy);
  add('Printed on', stamp(meta.generatedAt));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
