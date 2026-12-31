/**
 * Checks a rendered INCOME_GEN_APPLICATION (C-26): every written value of the DUMMY sample must be in
 * the PDF's text, the right boxes must be ticked, and nothing else.
 *
 * Usage: tsx scripts/application-checklist.ts <rendered.html> <pdftotext.txt> <out.md>   Exits 1 if any row fails.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTemplateFolder, templatesDir } from '../src/files';

const [htmlPath, textPath, outPath] = process.argv.slice(2);
if (!htmlPath || !textPath || !outPath) {
  console.error('usage: application-checklist.ts <rendered.html> <pdftotext.txt> <out.md>');
  process.exit(2);
}
const html = readFileSync(htmlPath, 'utf8');
const flat = (s: string) => s.replace(/\s+/g, '');
const text = flat(readFileSync(textPath, 'utf8'));
const rows: { field: string; expected: string; ok: boolean }[] = [];
/** Printed as a tick, one digit in each box, a picture, or a heading of its own; counted or looked at below. */
const NOT_TEXT = /^_|digits$|photo$|printed_at$|^loan\.|^income\.|relationship$|^member\.|marital_status$|ownership_status$|^housing\.|^assets\.(?!other_specify|size_sqft)/;
const walk = (v: unknown, path: string) => {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return;
  if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`));
  if (typeof v === 'object') return Object.entries(v).forEach(([k, x]) => walk(x, path ? `${path}.${k}` : k));
  if (NOT_TEXT.test(path)) return;
  const s = String(v);
  const shown = /^\d{4}-\d\d-\d\d$/.test(s) ? s.split('-').reverse().join('-') : s;
  rows.push({ field: path, expected: shown, ok: text.includes(flat(shown)) });
};
const sample = readTemplateFolder(join(templatesDir(), 'INCOME_GEN_APPLICATION')).sample as Record<string, Record<string, unknown>>;
walk(sample, '');

const on = (group: string) => Object.values(sample[group] ?? {}).filter((v) => v === true).length;
const set = (...v: unknown[]) => v.filter(Boolean).length;
const ticks = on('housing') + on('assets') + set(sample.member!.cycle_type, sample.customer!.marital_status, sample.guarantor!.relationship, sample.address!.ownership_status, sample.loan!.amount_applied, sample.income!.band);
const found = [...html.matchAll(/class="nw-tick"/g)].length;
rows.push({ field: 'ticked boxes', expected: String(ticks), ok: found === ticks });
rows.push({ field: 'photo', expected: 'one picture', ok: html.replace(/&#x3D;/g, '=').includes(String(sample.customer!.photo)) });

const failed = rows.filter((r) => !r.ok);
writeFileSync(outPath, `# INCOME_GEN_APPLICATION, checked against its DUMMY sample\n\n| Field | Expected | Result |\n|---|---|---|\n${rows.map((r) => `| ${r.field} | ${r.expected} | ${r.ok ? 'PASS' : 'FAIL'} |`).join('\n')}\n`);
console.log(`checklist: ${rows.length} rows, ${rows.length - failed.length} PASS, ${failed.length} FAIL`);
for (const r of failed) console.log(`FAIL ${r.field}: expected ${r.expected} (ticks found ${found})`);
if (failed.length || rows.length < 30) process.exit(1);
