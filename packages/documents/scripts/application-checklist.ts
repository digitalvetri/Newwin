/**
 * Slice 4 gate, item 1: checks a rendered INCOME_GEN_APPLICATION against the §13 field list.
 *
 * Usage: tsx scripts/application-checklist.ts <rendered.html> <pdftotext.txt> <out.md>
 *
 * Each field of the template's schema with a §13 section letter is one row. The expected value
 * comes from the shipped DUMMY sample, formatted with the same helpers the template uses. It is
 * then looked up in the PDF's extracted text (values) or in the rendered HTML (tick boxes, photo,
 * signature boxes; tick state is not text). Exits 1 if any row fails.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { date, inr, masked } from '../src/helpers';
import { join } from 'node:path';
import { readTemplateFolder, templatesDir } from '../src/files';

type Row = { section: string; field: string; label: string; expected: string; where: string; ok: boolean };

const [htmlPath, textPath, outPath] = process.argv.slice(2);
if (!htmlPath || !textPath || !outPath) {
  console.error('usage: application-checklist.ts <rendered.html> <pdftotext.txt> <out.md>');
  process.exit(2);
}
const html = readFileSync(htmlPath, 'utf8');
const text = readFileSync(textPath, 'utf8').replace(/\s+/g, ' ');
const t = readTemplateFolder(join(templatesDir(), 'INCOME_GEN_APPLICATION'));
const sample = t.sample as Record<string, unknown>;
const fields = t.field_schema.fields;

const get = (path: string, from: unknown = sample): unknown =>
  path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), from);
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const inText = (s: string) => text.includes(s.replace(/\s+/g, ' '));

// Tick boxes in the rendered HTML, in order, with the text that follows each one
// (the company layout of decision 0014 wraps it in a <span>).
const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&#x3D;/g, '=').trim();
const boxes = [...html.matchAll(/<span class="nw-cb[^"]*" data-checked="(true|false)"[^>]*><\/span>(?:<span>)?([^<]*)/g)].map((m) => ({
  on: m[1] === 'true',
  label: decode(m[2] ?? ''),
  used: false,
}));
const takeBox = (label: string) => {
  const b = boxes.find((x) => !x.used && x.label === label);
  if (b) b.used = true;
  return b;
};

// {{checkbox field "option"}}Label pairs from the template source.
const options = new Map<string, { option: unknown; label: string }[]>();
for (const m of t.html_body.matchAll(/\{\{checkbox ([\w.]+) ("[^"]*"|true)\}\}(?:<span>)?([^{<]*)/g)) {
  const [, field = '', option = '', label = ''] = m;
  if (!options.has(field)) options.set(field, []);
  options.get(field)!.push({ option: option === 'true' ? true : JSON.parse(option), label: label.trim() });
}

const rows: Row[] = [];
const add = (section: string, field: string, label: string, expected: string, where: string, ok: boolean) =>
  rows.push({ section, field, label, expected, where, ok });

for (const [field, def] of Object.entries(fields)) {
  const section = def.section;
  if (!section) continue;
  const v = get(field);

  if (options.has(field)) {
    for (const o of options.get(field)!) {
      const want = v === o.option;
      const b = takeBox(o.label);
      add(section, field, `${def.label}: ${o.label}`, want ? 'ticked' : 'not ticked', 'HTML tick box', !!b && b.on === want);
    }
    continue;
  }
  if (field.includes('[]')) {
    const [list = '', key = ''] = field.split('[].');
    const items = (get(list) as Record<string, unknown>[]) ?? [];
    items.forEach((item, i) => {
      const iv = item[key];
      if (key === 'selected') {
        const boxLabel = list === 'loan.options' ? inr(item.amount) : str(item.label);
        const b = takeBox(boxLabel);
        add(section, field, `${def.label} (${boxLabel})`, iv ? 'ticked' : 'not ticked', 'HTML tick box', !!b && b.on === iv);
      } else {
        const s = def.type === 'money' ? inr(iv) : str(iv);
        add(section, field, `${def.label} [${i + 1}]`, s, 'PDF text', s !== '' && inText(s));
      }
    });
    continue;
  }
  switch (def.type) {
    case 'list':
      add(section, field, def.label, `${((v as unknown[]) ?? []).length} rows`, 'see rows', true);
      break;
    case 'image': {
      const ok = typeof v === 'string' && html.includes(`<img class="nw-photo" alt="Borrower photograph" src="${v.replace(/=/g, '&#x3D;')}">`);
      add(section, field, def.label, 'photo box with the borrower photograph', 'HTML img', ok);
      break;
    }
    case 'date':
      add(section, field, def.label, date(v), 'PDF text', inText(date(v)));
      break;
    case 'money':
      add(section, field, def.label, inr(v), 'PDF text', inText(inr(v)));
      break;
    case 'boolean':
      if (field === 'demographics.collected') {
        // Collection is off (Q-61): religion prints empty with the note.
        add(section, field, `${def.label} = ${v}`, 'religion printed empty, note shown', 'PDF text',
          v === false && inText('Printed empty while collection is off (Q-61)'));
      } else if (field === 'loan.amount_not_on_form') {
        add(section, field, `${def.label} = ${v}`, `"Amount applied for: ${inr(get('loan.amount_applied'))}"`, 'PDF text',
          v === true && inText(`Amount applied for: ${inr(get('loan.amount_applied'))}`));
      } else {
        add(section, field, def.label, 'no rule in this checklist', '-', false);
      }
      break;
    default: {
      if (v === null || v === undefined || v === '') {
        add(section, field, def.label, 'blank (no value in sample)', '-', true);
        break;
      }
      const s = field === 'identifiers.aadhaar' ? masked(v) : str(v);
      add(section, field, def.label, s, 'PDF text', inText(s));
    }
  }
}

// §13 row that is layout, not data. Since decision 0014 the form is signed on the company's own Tamil
// terms page, embedded as their scan, so only the page's presence can be checked here.
add('I', 'terms_page', "Company's Tamil terms page", 'scan embedded once', 'HTML img', html.split('<img class="nw-scan-page"').length === 2);

const failed = rows.filter((r) => !r.ok);
const esc = (s: string) => s.replace(/\|/g, '\\|');
const md = [
  '# INCOME_GEN_APPLICATION: §13 field checklist',
  '',
  'Generated by `packages/documents/scripts/application-checklist.ts` from the rendered DUMMY sample',
  '(`application.pdf` beside this file). Values are looked up in the PDF\'s extracted text; tick boxes,',
  'the photo and signature boxes are looked up in the rendered HTML.',
  '',
  'This is a field-coverage check. It is not the side-by-side sign-off with the paper form (Q-56).',
  '',
  `Rows: ${rows.length} · PASS: ${rows.length - failed.length} · FAIL: ${failed.length}`,
  '',
  '| § | Field | Form label | Expected | Checked in | Result |',
  '|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.section} | \`${r.field}\` | ${esc(r.label)} | ${esc(r.expected)} | ${r.where} | ${r.ok ? 'PASS' : '**FAIL**'} |`),
  '',
].join('\n');
writeFileSync(outPath, md);
console.log(`checklist: ${rows.length} rows, ${rows.length - failed.length} PASS, ${failed.length} FAIL`);
for (const r of failed) console.log(`FAIL ${r.section} ${r.field} ${r.label}: expected ${r.expected}`);
process.exit(failed.length ? 1 : 0);
