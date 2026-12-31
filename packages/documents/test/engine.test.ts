import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyseTemplate,
  assertValid,
  checkCss,
  checkHtml,
  date,
  datetime,
  hasDummyMarker,
  hasPendingText,
  inr,
  inrWords,
  masked,
  readAllTemplates,
  renderHtml,
  sha256,
  tamilNumber,
  templatesDir,
  TemplateError,
  type TemplateVersion,
} from '../src/index.js';

const base = (html: string, fields: string[] = [], css = ''): TemplateVersion => ({
  code: 'T',
  version: 1,
  language: 'en',
  html_body: html,
  css_body: css,
  field_schema: { fields: Object.fromEntries(fields.map((f) => [f, { label: f }])) },
  page_setup: { size: 'A4' },
});

describe('helpers (§23.3)', () => {
  it('formats money the Indian way from decimal strings', () => {
    expect(inr('100000')).toBe('₹1,00,000.00');
    expect(inr('1234567.5')).toBe('₹12,34,567.50');
    expect(inr('999.995')).toBe('₹1,000.00');
    expect(inr('0.10')).toBe('₹0.10');
    expect(inr('')).toBe('');
  });
  it('writes amounts in English words, Indian system', () => {
    expect(inrWords('100000.00')).toBe('Rupees One Lakh Only');
    expect(inrWords('1100.00')).toBe('Rupees One Thousand One Hundred Only');
    expect(inrWords('12345678.50')).toBe('Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Fifty Paise Only');
  });
  it('dates: plain dates as written, timestamps in IST', () => {
    expect(date('1990-08-15')).toBe('15-08-1990');
    expect(date('2027-01-04T20:00:00Z')).toBe('05-01-2027');
    expect(datetime('2027-01-11T04:35:00Z')).toBe('11-01-2027 10:05 IST');
    expect(() => date('not a date')).toThrow();
  });
  it('masks all but the last four', () => {
    expect(masked('234567890124')).toBe('XXXXXXXX0124');
    expect(masked('XXXXXXXX0124')).toBe('XXXXXXXX0124');
    expect(masked('ABCDE1234F')).toBe('XXXXXX234F');
  });
  it('draws checkboxes as boxes, not font symbols', () => {
    const html = renderHtml(base('{{checkbox a "x"}}{{checkbox b true}}', ['a', 'b']), { a: 'x', b: false });
    expect(html).toContain('<span class="nw-cb nw-cb-on" data-checked="true"');
    expect(html).toContain('<span class="nw-cb" data-checked="false"');
    expect(html).not.toMatch(/[☐☑☒✓✔]/);
  });
});

describe('safety: scripts, handlers and outside links are refused (§27.26 unsafe_html)', () => {
  const bad: [string, string][] = [
    ['<script>alert(1)</script>', '<script>'],
    ['<p onclick="x()">a</p>', 'onclick'],
    ['<a href="https://example.com">a</a>', 'href'],
    ['<img src="https://example.com/x.png">', '<img>'],
    ['<iframe></iframe>', '<iframe>'],
    ['<p style="background:url(https://x)">a</p>', 'url()'],
    ['<p class="{{a}}">a</p>', 'inside attributes'],
    ['<style>p{}</style>', '<style>'],
    ['<a href="javascript:alert(1)">a</a>', 'javascript:'],
  ];
  for (const [html, why] of bad) {
    it(`refuses ${html}`, () => {
      expect(checkHtml(html).map((i) => i.message).join(' ')).toContain(why);
    });
  }
  it('refuses @import and url() in CSS', () => {
    expect(checkCss('@import "x.css";')).toHaveLength(1);
    expect(checkCss('p{background:url(https://example.com/a.png)}')).toHaveLength(1);
    expect(checkCss('p{color:#000}')).toHaveLength(0);
  });
  it('refuses unknown helpers, other blocks, partials and {{{ }}}', () => {
    const msgs = (h: string) => analyseTemplate(h).issues.map((i) => i.message).join(' ');
    expect(msgs('{{lookup a "b"}}')).toContain('Unknown helper lookup');
    expect(msgs('{{#with a}}x{{/with}}')).toContain('Block with is not allowed');
    expect(msgs('{{> p}}')).toContain('Partials');
    expect(msgs('{{{a}}}')).toContain('Unescaped');
  });
  it('escapes values: a name with markup prints as text', () => {
    const html = renderHtml(base('<p>{{n}}</p>', ['n']), { n: '<script>x</script>' });
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
  });
});

describe('fields: every field the template reads must be declared (422 unknown_field)', () => {
  it('follows each blocks and parent paths', () => {
    const { fields } = analyseTemplate('{{#each a.rows}}{{name}} {{../a.title}} {{@index}} {{inr this.amt}}{{/each}}{{@root.x}}');
    expect([...fields].sort()).toEqual(['a.rows', 'a.rows[].amt', 'a.rows[].name', 'a.title', 'x']);
  });
  it('refuses an undeclared field', () => {
    try {
      assertValid(base('{{customer.full_name}} {{customer.secret}}', ['customer.full_name']));
      expect.unreachable();
    } catch (e) {
      expect((e as TemplateError).code).toBe('unknown_field');
      expect((e as TemplateError).issues[0]!.message).toContain('customer.secret');
    }
  });
});

describe('the shipped templates', () => {
  const all = readAllTemplates();
  it('are the forms of the work order (C-24, C-26) and the §33.6 check', () => {
    expect(all.map((t) => t.code)).toEqual(['GROUP_FORM', 'INCOME_GEN_APPLICATION', 'LOAN_CARD', 'LOAN_TERMS_SHEET', 'PAYMENT_RECEIPT', 'PAYOUT_RECEIPT', 'TAMIL_LOAN_FORM', 'TAMIL_RENDER_CHECK']);
    expect(all.filter((t) => t.test_only).map((t) => t.code)).toEqual(['TAMIL_RENDER_CHECK']);
  });
  for (const t of all) {
    describe(t.code, () => {
      it('is safe, declares every field it uses, and its sample has every declared field', () => {
        assertValid(t);
        const flat = new Set<string>();
        const walk = (o: unknown, p: string) => {
          if (Array.isArray(o)) {
            flat.add(p);
            if (o[0] && typeof o[0] === 'object') walk(o[0], `${p}[]`);
          } else if (o && typeof o === 'object') {
            for (const [k, v] of Object.entries(o)) if (!k.startsWith('_')) walk(v, p ? `${p}.${k}` : k);
          } else flat.add(p);
        };
        walk(t.sample, '');
        expect(Object.keys(t.field_schema.fields).filter((f) => !flat.has(f))).toEqual([]);
      });
      it('renders the same bytes twice from the same version and data', () => {
        const v = { ...t, version: 1 };
        const a = renderHtml(v, t.sample);
        const b = renderHtml(v, structuredClone(t.sample));
        expect(sha256(a)).toBe(sha256(b));
      });
      it('uses no Tamil wording outside the page New Win gave (rule 7)', () => {
        const tamil = /[\u0B80-\u0BFF]/;
        if (t.code === 'TAMIL_RENDER_CHECK' || t.code === 'TAMIL_LOAN_FORM') return; // quoted verbatim; the second is compared below
        expect(tamil.test(t.html_body)).toBe(false);
      });
    });
  }
  it('no layout carries a DUMMY LAYOUT marker: they follow New Win\u2019s own papers', () => {
    expect(all.filter((t) => hasDummyMarker(t.html_body)).map((t) => t.code)).toEqual([]);
  });
  it('the Tamil page is the work order\u2019s text, letter for letter (C-26, rule 7)', () => {
    const order = readFileSync(join(templatesDir(), '..', '..', '..', 'docs', 'NEWWIN_FINAL.md'), 'utf8');
    const tamil = (x: string) => x.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, ' ').match(/[\u0B80-\u0BFF]+/g) ?? [];
    const quoted = order.slice(order.indexOf('## C-26')).split('\n## ')[0]!.split('\n').filter((l) => l.startsWith('>')).join('\n');
    const words = tamil(all.find((t) => t.code === 'TAMIL_LOAN_FORM')!.html_body);
    expect(words.length).toBeGreaterThan(100);
    expect(words).toEqual(tamil(quoted));
  });
  it('writes amounts in Tamil number words', () => {
    expect(tamilNumber(10000)).toBe('பத்தாயிரம்');
    expect(tamilNumber(0)).toBeNull();
    expect(tamilNumber(10_000_000)).toBeNull();
  });
});
