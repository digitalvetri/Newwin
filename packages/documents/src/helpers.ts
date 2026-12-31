import { Decimal } from 'decimal.js';
import Handlebars from 'handlebars';
import { LOGO_DATA_URI } from './logo.js';
import { WORDMARKS } from './artwork.js';
import { TAMIL_TERMS_PAGE_URI } from './tamil-terms.js';

/**
 * The approved helpers (§23.3). Templates may call only these, plus the each, if and unless blocks.
 * Every helper is deterministic: no clock, no locale of the machine, no network.
 * Values come from the data snapshot as strings (money as "1234.50", dates as ISO strings).
 */

const esc = Handlebars.Utils.escapeExpression;
const safe = (html: string) => new Handlebars.SafeString(html);

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

/** Groups digits the Indian way: 1,00,000. */
function groupIndian(intPart: string): string {
  if (intPart.length <= 3) return intPart;
  const last3 = intPart.slice(-3);
  const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

/** ₹1,00,000.00. Money arrives as a decimal string; floating point is never used (rule 2). */
export function inr(v: unknown): string {
  const s = str(v);
  if (s === '') return '';
  const d = new Decimal(s).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const [i, f] = d.abs().toFixed(2).split('.') as [string, string];
  return `${d.isNegative() ? '-' : ''}₹${groupIndian(i)}.${f}`;
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function below100(n: number): string {
  if (n < 20) return ONES[n]!;
  return `${TENS[Math.floor(n / 10)]!}${n % 10 ? ` ${ONES[n % 10]!}` : ''}`;
}
function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]!} Hundred` : '', r ? below100(r) : ''].filter(Boolean).join(' ');
}

/** Whole number in English words, Indian system (thousand, lakh, crore). */
function words(n: bigint): string {
  if (n === 0n) return 'Zero';
  const parts: string[] = [];
  const crore = n / 10000000n;
  let rest = n % 10000000n;
  if (crore > 0n) parts.push(`${words(crore)} Crore`);
  const lakh = Number(rest / 100000n);
  rest %= 100000n;
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  const thousand = Number(rest / 1000n);
  rest %= 1000n;
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (rest > 0n) parts.push(below1000(Number(rest)));
  return parts.join(' ');
}

/**
 * Amount in English words: "Rupees One Lakh Only". Tamil number words for the loan form are in
 * tamil-numbers.ts.
 */
export function inrWords(v: unknown): string {
  const s = str(v);
  if (s === '') return '';
  const d = new Decimal(s).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).abs();
  const [i, f] = d.toFixed(2).split('.') as [string, string];
  const paise = Number(f);
  return `Rupees ${words(BigInt(i))}${paise ? ` and ${below100(paise)} Paise` : ''} Only`;
}

const IST = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function istParts(v: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of IST.formatToParts(new Date(v))) out[p.type] = p.value;
  return out;
}

/** 15-08-1990. A plain date stays as written; a timestamp is shown in IST. */
export function date(v: unknown): string {
  const s = str(v);
  if (s === '') return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  if (Number.isNaN(Date.parse(s))) throw new Error(`date: ${JSON.stringify(s)} is not a date`);
  const p = istParts(s);
  return `${p.day}-${p.month}-${p.year}`;
}

/** 04-01-2027 10:05 IST. */
export function datetime(v: unknown): string {
  const s = str(v);
  if (s === '') return '';
  if (Number.isNaN(Date.parse(s))) throw new Error(`datetime: ${JSON.stringify(s)} is not a timestamp`);
  const p = istParts(s);
  return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute} IST`;
}

/** XXXXXXXX1234: everything but the last four letters or digits becomes X. */
export function masked(v: unknown): string {
  const s = str(v).replace(/\s+/g, '');
  if (s === '') return '';
  if (s.length <= 4) return s;
  return s.slice(0, -4).replace(/[A-Za-z0-9]/g, 'X') + s.slice(-4);
}

/** A box drawn with CSS, never a font symbol (§23.3). Ticked when value equals option. */
export function checkbox(value: unknown, option: unknown): Handlebars.SafeString {
  const on = value === option || (typeof option === 'string' && str(value) === option);
  return safe(`<span class="nw-cb${on ? ' nw-cb-on' : ''}" data-checked="${on}" aria-label="${on ? 'ticked' : 'not ticked'}"></span>`);
}

const DATA_IMAGE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/;

/** The borrower photograph, embedded from the snapshot. An empty box when there is none. */
export function photo(v: unknown): Handlebars.SafeString {
  const s = str(v);
  if (s === '') return safe('<span class="nw-photo nw-photo-empty">Photo</span>');
  if (!DATA_IMAGE.test(s)) throw new Error('photo: only an embedded PNG or JPEG image is allowed');
  return safe(`<img class="nw-photo" alt="Borrower photograph" src="${esc(s)}">`);
}

/** The company logo, embedded (decision 0013). Takes no value from the data. */
export function logo(): Handlebars.SafeString {
  return safe(`<img class="nw-logo" alt="New Win logo" src="${LOGO_DATA_URI}">`);
}

/** The scan of the Tamil page. Only versions of the form saved before 31 Dec 2026 use it; the text is now real text. */
export function tamil_terms_page(): Handlebars.SafeString {
  return safe(`<img class="nw-scan-page" alt="Terms and loan form in Tamil, as supplied by the company" src="${TAMIL_TERMS_PAGE_URI}">`);
}

/** The logo in print size, for New Win's own paper forms. */
export function logo_print(): Handlebars.SafeString {
  return safe('<i class="nw-art nw-art-logo" role="img" aria-label="New Win logo"></i>');
}

/** A heading of the paper forms in New Win's own lettering. */
export function wordmark(name: unknown): Handlebars.SafeString {
  const w = WORDMARKS[str(name)];
  if (!w) throw new Error(`wordmark: unknown name ${JSON.stringify(name)}`);
  return safe(`<i class="nw-art nw-art-${str(name)}" role="img" aria-label="${w.text}"></i>`);
}

/** A picture from the snapshot that is not a person: the company's payment QR. */
export function picture(v: unknown): Handlebars.SafeString {
  const s = str(v);
  if (!DATA_IMAGE.test(s)) throw new Error('picture: only an embedded PNG or JPEG image is allowed');
  return safe(`<img class="nw-art" alt="Payment QR code" src="${esc(s)}">`);
}

/** The tick inside a box that the form itself draws. Nothing when the value is another one. */
export function tick(value: unknown, option: unknown): Handlebars.SafeString {
  return safe(value === option || (typeof option === 'string' && str(value) === option) ? '<span class="nw-tick" role="img" aria-label="ticked"></span>' : '');
}

/** One character for one box: date of birth, age, PIN code, counts. */
export function digit(v: unknown, i: unknown): string {
  return str(v).charAt(Number(i));
}

/** Text in smaller letters when it is longer than its line, so nothing is cut off. Width and size in form units. */
export function fit(v: unknown, width: unknown, size: unknown): Handlebars.SafeString {
  const s = str(v);
  if (!s) return safe('');
  // Tamil letters are wider than Latin ones; combining signs take no room of their own.
  const wide = [...s].reduce((n, c) => n + (/\p{M}/u.test(c) && !/[\u0BBE-\u0BC8\u0BCA-\u0BCC]/.test(c) ? 0 : /[\u0B80-\u0BFF]/.test(c) ? 0.8 : /[A-Z]/.test(c) ? 0.7 : 0.54), 0);
  const px = Math.max(6, Math.min(Number(size), Math.floor((Number(width) / wide) * 10) / 10));
  return safe(`<span class="nw-fit" style="font-size:${px}px">${esc(s)}</span>`);
}

/** 1,00,000 or 1,00,000.50: a figure in a column whose heading says it is money. */
export function amount(v: unknown): string {
  return inr(v).replace('₹', '').replace(/\.00$/, '');
}

const SIGNERS: Record<string, string> = {
  borrower: 'Signature of borrower',
  borrower_thumb: 'Thumb impression of borrower',
  group_leader: 'Signature of group leader',
  contact_officer: 'Signature of contact officer',
  guarantor: 'Signature of guarantor',
  agent: 'Signature of Field Executive',
  authorised_signatory: 'Authorised signatory',
};

/** A labelled signature or thumb-impression box (§14.5). */
export function signature(role: unknown): Handlebars.SafeString {
  const label = SIGNERS[str(role)];
  if (!label) throw new Error(`signature: unknown signer ${JSON.stringify(role)}`);
  const thumb = str(role).endsWith('_thumb');
  return safe(`<span class="nw-sign${thumb ? ' nw-thumb' : ''}" data-signer="${esc(str(role))}"><span class="nw-sign-space"></span><span class="nw-sign-label">${label}</span></span>`);
}

export const HELPERS = {
  logo,
  logo_print,
  wordmark,
  picture,
  tick,
  digit: (v: unknown, i: unknown) => digit(v, i),
  fit,
  amount: (v: unknown) => amount(v),
  tamil_terms_page,
  checkbox,
  inr: (v: unknown) => inr(v),
  inr_words: (v: unknown) => inrWords(v),
  date: (v: unknown) => date(v),
  datetime: (v: unknown) => datetime(v),
  masked: (v: unknown) => masked(v),
  photo,
  signature,
} as const;

export const HELPER_NAMES: ReadonlySet<string> = new Set(Object.keys(HELPERS));
export const BLOCK_HELPERS: ReadonlySet<string> = new Set(['each', 'if', 'unless']);
export const SIGNER_ROLES: readonly string[] = Object.keys(SIGNERS);
