import { createHash } from 'node:crypto';
import Handlebars from 'handlebars';
import { analyseTemplate, checkCss, checkFieldSchema, checkHtml, unknownFields, type FieldSchema, type TemplateIssue } from './check.js';
import { HELPERS } from './helpers.js';

export interface PageSetup {
  size: 'A4' | 'A5' | 'Letter';
  orientation?: 'portrait' | 'landscape';
  /** Page margin in millimetres. */
  margin_mm?: number;
}

export interface TemplateVersion {
  code: string;
  version: number;
  language: 'ta' | 'en' | 'ta_en';
  html_body: string;
  css_body: string;
  field_schema: FieldSchema;
  page_setup: PageSetup;
}

export class TemplateError extends Error {
  constructor(
    readonly code: 'unsafe_html' | 'unknown_field',
    readonly issues: TemplateIssue[],
  ) {
    super(`${code}: ${issues.map((i) => i.message).join('; ')}`);
  }
}

/** Safety checks only (create, §27.26 "scripts and external links refused"). Throws unsafe_html. */
export function assertSafe(t: Pick<TemplateVersion, 'html_body' | 'css_body' | 'field_schema'>): Set<string> {
  const { issues, fields } = analyseTemplate(t.html_body);
  const all = [...checkHtml(t.html_body), ...checkCss(t.css_body), ...issues, ...checkFieldSchema(t.field_schema)];
  if (all.length) throw new TemplateError('unsafe_html', all);
  return fields;
}

/** Safety plus every field declared (preview and activation). Throws unsafe_html or unknown_field. */
export function assertValid(t: Pick<TemplateVersion, 'html_body' | 'css_body' | 'field_schema'>): void {
  const used = assertSafe(t);
  const unknown = unknownFields(used, t.field_schema);
  if (unknown.length) throw new TemplateError('unknown_field', unknown.map((f) => ({ field: 'html_body', message: `${f} is not in field_schema` })));
}

const hbs = Handlebars.create();
for (const [name, fn] of Object.entries(HELPERS)) hbs.registerHelper(name, fn as Handlebars.HelperDelegate);
const KNOWN_HELPERS = Object.fromEntries([...Object.keys(HELPERS), 'each', 'if', 'unless'].map((h) => [h, true]));

/** Styles every document shares: Tamil fonts, drawn checkboxes, photo and signature boxes, watermark. */
export const BASE_CSS = `
*{box-sizing:border-box}
html{font-family:"Noto Sans","Noto Sans Tamil",sans-serif;font-size:10pt;color:#000;line-height:1.35}
[lang|="ta"],.ta{font-family:"Noto Sans Tamil","Noto Serif Tamil",sans-serif;line-height:1.6}
h1{font-size:13pt;margin:0 0 2mm}h2{font-size:10.5pt;margin:4mm 0 1.5mm;border-bottom:0.3mm solid #000}
table{border-collapse:collapse;width:100%}th,td{border:0.2mm solid #000;padding:1mm 1.5mm;text-align:left;vertical-align:top}
thead{display:table-header-group}tr{break-inside:avoid}
.nw-cb{display:inline-block;width:3.4mm;height:3.4mm;border:0.3mm solid #000;vertical-align:-0.6mm;margin-right:1mm;position:relative}
.nw-cb-on::after{content:"";position:absolute;left:1mm;top:0.1mm;width:1.1mm;height:2.2mm;border:solid #000;border-width:0 0.45mm 0.45mm 0;transform:rotate(45deg)}
.nw-logo{display:block;width:18mm;height:18mm;object-fit:contain}
.nw-brand{display:flex;align-items:center;gap:3mm}
.nw-scan-page{display:block;width:100%;height:auto;max-height:270mm;object-fit:contain;border:0.4mm solid #000}
.brand-mark .nw-logo{width:100%;height:auto;max-height:22mm}
.nw-photo{display:inline-block;width:30mm;height:38mm;border:0.3mm solid #000;object-fit:cover}
.nw-photo-empty{display:inline-flex;align-items:center;justify-content:center;color:#555}
.nw-sign{display:inline-block;width:55mm;margin:6mm 4mm 0 0;vertical-align:top}
.nw-sign-space{display:block;height:16mm;border-bottom:0.3mm solid #000}.nw-thumb .nw-sign-space{height:22mm;width:22mm;border:0.3mm solid #000}
.nw-sign-label{display:block;font-size:8pt}
.nw-dummy-banner{border:0.4mm dashed #000;padding:1mm 2mm;margin-bottom:3mm;font-weight:700;text-align:center}
.nw-watermark{position:fixed;top:45%;left:0;right:0;text-align:center;font-size:44pt;font-weight:700;color:rgba(0,0,0,0.12);transform:rotate(-30deg);pointer-events:none}
.pending{border:0.3mm dashed #000;padding:1mm 2mm;margin:1mm 0}
`;

function pageCss(p: PageSetup): string {
  return `@page{size:${p.size} ${p.orientation ?? 'portrait'};margin:${p.margin_mm ?? 12}mm}`;
}

export interface RenderOptions {
  /** Preview with DUMMY data: a visible watermark on every page (§27.26). */
  watermark?: string;
}

/**
 * Merges a snapshot into a template version and returns a complete HTML document.
 * Same template version and same snapshot give the same bytes (no clock, no randomness).
 */
export function renderHtml(t: TemplateVersion, snapshot: unknown, opts: RenderOptions = {}): string {
  assertValid(t);
  const body = hbs.compile(t.html_body, { knownHelpers: KNOWN_HELPERS, knownHelpersOnly: true, strict: false, noEscape: false })(snapshot, {
    allowProtoPropertiesByDefault: false,
    allowProtoMethodsByDefault: false,
  });
  const lang = t.language === 'en' ? 'en' : 'ta';
  const mark = opts.watermark ? `<div class="nw-watermark">${Handlebars.Utils.escapeExpression(opts.watermark)}</div>` : '';
  return (
    `<!DOCTYPE html>\n<html lang="${lang}"><head><meta charset="utf-8">` +
    `<title>${t.code} v${t.version}</title>` +
    `<style>${pageCss(t.page_setup)}${BASE_CSS}${t.css_body}</style></head>` +
    `<body data-template="${t.code}" data-version="${t.version}">${mark}${body}</body></html>\n`
  );
}

export function sha256(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}
