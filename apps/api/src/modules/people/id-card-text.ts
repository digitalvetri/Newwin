import type { SecondIdType } from '@newwin/contracts';

/**
 * Finds the details in the words read from a photo of an ID card (C-05). Everything runs on New Win's
 * own server. A field that is not clearly there is left out: the user types it. Reading a card is not
 * the same as verifying it.
 */
export interface CardDetails {
  number?: string;
  name_on_card?: string;
  relative_name?: string;
  date_of_birth?: string;
  age_on_card?: number;
  address?: string;
  valid_until?: string;
  family?: { full_name: string; relationship?: string; age?: number }[];
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DATE = /(\d{1,2})\s*[/.\-]\s*(\d{1,2}|[A-Z]{3})\s*[/.\-]\s*(\d{4})/i;

/** 05/08/1990, 5-8-1990 or 05-AUG-1990 as 1990-08-05; null for a date that does not exist. */
export function readDate(text: string): string | null {
  const m = DATE.exec(text);
  if (!m) return null;
  const month = /^\d/.test(m[2]!) ? Number(m[2]) : MONTHS.indexOf(m[2]!.toUpperCase()) + 1;
  const iso = `${m[3]}-${String(month).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}

const clean = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s:.,;|'"=~*\-]+|[\s:,;|'"=~*\-]+$/g, '').trim();
/** Hides anything like an Aadhaar number in text that will be shown and saved (rule 5). */
const noIds = (s: string) => s.replace(/\d{4}[\s-]?\d{4}[\s-]?\d{4}/g, '').replace(/\s+/g, ' ');
const isName = (s: string) => /^[A-Za-z][A-Za-z .']{1,98}$/.test(s) && s.replace(/[^A-Za-z]/g, '').length >= 3;
const HEADING = /GOVT|GOVERNMENT|INDIA|INCOME|TAX|DEPARTMENT|PERMANENT|ACCOUNT|NUMBER|CARD|SIGNATURE|ELECTION|COMMISSION|IDENTITY|REPUBLIC|DRIVING|LICEN[CS]E|UNION|STATE|TRANSPORT|FAMILY|CIVIL|SUPPLIES|RATION|DATE|BIRTH|DUMMY SAMPLE/i;

/** The words after a label on its line, or on the next line that has any. */
function after(lines: string[], label: RegExp, accept: (s: string) => boolean): string | undefined {
  for (let i = 0; i < lines.length; i++) {
    const m = label.exec(lines[i]!);
    if (!m) continue;
    const same = clean(lines[i]!.slice(m.index + m[0].length));
    if (accept(same)) return same;
    for (const next of lines.slice(i + 1, i + 3)) {
      const c = clean(next);
      if (c && accept(c) && !HEADING.test(c)) return c;
    }
  }
  return undefined;
}

function addressAfter(lines: string[], label: RegExp): string | undefined {
  const i = lines.findIndex((l) => label.test(l));
  if (i < 0) return undefined;
  const out: string[] = [];
  for (const [n, l] of [lines[i]!.replace(label, ' '), ...lines.slice(i + 1, i + 7)].entries()) {
    const c = clean(l);
    if (n > 0 && (/^(date|dob|valid|name|sex|gender|age|sign|issue|blood|s\/o|father|husband|head|members?)\b/i.test(c) || HEADING.test(c))) break;
    if (c) out.push(c);
    if (/\b[1-9]\d{5}\b/.test(c)) break;
  }
  return clean(noIds(out.join(', '))).slice(0, 400) || undefined;
}

const LABEL_NAME = /(?:elector'?s?\s+name|name\s+of\s+(?:the\s+)?holder|\bname)\s*[:;.\-]*/i;
const LABEL_RELATIVE = /(?:father|husband|guardian|mother|relation)(?:'?s?)?(?:\s+name)?\s*[:;.\-]*|\b[SDWC]\s*\/\s*[O0]\b\s*[:;.\-]*/i;
const LABEL_DOB = /(?:date\s+of\s+birth|d\.?\s?o\.?\s?b\.?)[^0-9]*/i;

function labelled(lines: string[]) {
  const own = lines.filter((l) => !/father|husband|mother|guardian|relation|surname/i.test(l));
  return { name: after(own, LABEL_NAME, isName), relative: after(lines, LABEL_RELATIVE, isName) };
}

function dob(lines: string[]): string | undefined {
  for (let i = 0; i < lines.length; i++) if (LABEL_DOB.test(lines[i]!)) return readDate(lines[i]!) ?? readDate(lines[i + 1] ?? '') ?? undefined;
  return undefined;
}

/** Letters where the PAN has letters and digits where it has digits: OCR mixes O with 0 and I with 1. */
function findPan(text: string): string | undefined {
  const letter: Record<string, string> = { '0': 'O', '1': 'I', '5': 'S', '8': 'B', '2': 'Z' };
  const digit: Record<string, string> = { O: '0', I: '1', L: '1', S: '5', B: '8', Z: '2' };
  for (const m of text.toUpperCase().matchAll(/\b[A-Z0-9]{10}\b/g)) {
    const w = [...m[0]];
    const fixed = w.map((c, i) => (i < 5 || i === 9 ? (letter[c] ?? c) : (digit[c] ?? c))).join('');
    const changed = w.filter((c, i) => c !== fixed[i]).length;
    if (/^[A-Z]{5}\d{4}[A-Z]$/.test(fixed) && changed <= 2) return fixed;
  }
  return undefined;
}

function pan(lines: string[], text: string): CardDetails {
  const l = labelled(lines);
  let name = l.name;
  let relative = l.relative;
  if (!name || !relative) {
    // The older card has no labels: the holder's name, the father's name, then the date of birth.
    const upTo = lines.findIndex((x) => DATE.test(x));
    const names = lines.slice(0, upTo < 0 ? lines.length : upTo).map(clean).filter((x) => isName(x) && x === x.toUpperCase() && !HEADING.test(x));
    name ??= names[0];
    relative ??= names.find((n) => n !== name);
  }
  return { number: findPan(text), name_on_card: name, relative_name: relative, date_of_birth: dob(lines) ?? readDate(text) ?? undefined };
}

function voter(lines: string[], text: string): CardDetails {
  const l = labelled(lines);
  const age = /\bage\b[^\n]*?[:\-]\s*(\d{2})\b/i.exec(text)?.[1];
  return { number: /\b[A-Z]{3}\s?\d{7}\b/.exec(text.toUpperCase())?.[0]?.replace(/\s/g, ''), name_on_card: l.name, relative_name: l.relative, date_of_birth: dob(lines), ...(age ? { age_on_card: Number(age) } : {}), address: addressAfter(lines, /address\s*[:;.\-]*/i) };
}

function licence(lines: string[], text: string): CardDetails {
  const n = /\b([A-Z]{2})[\s-]?(\d{2})[\s-]?((?:19|20)\d{2})[\s-]?(\d{7})\b/.exec(text.toUpperCase());
  let valid: string | undefined;
  for (let i = 0; i < lines.length && !valid; i++) {
    const m = /valid(?:ity)?\s*(?:till|until|up\s?to|\(nt\)|to)?/i.exec(lines[i]!);
    if (m) valid = readDate(lines[i]!.slice(m.index)) ?? readDate(lines[i + 1] ?? '') ?? undefined;
  }
  return { number: n ? `${n[1]}${n[2]}${n[3]}${n[4]}` : undefined, name_on_card: labelled(lines).name, date_of_birth: dob(lines), address: addressAfter(lines, /address\s*[:;.\-]*/i), valid_until: valid };
}

function ration(lines: string[], text: string): CardDetails {
  const number = /(?:card\s*(?:no|number)|r\.?c\.?\s*no)[^A-Z0-9\n]*([A-Z0-9/]{6,20})/i.exec(text)?.[1] ?? /\b\d{2,3}\/[A-Z]\/\d{5,8}\b/i.exec(text)?.[0];
  const family: NonNullable<CardDetails['family']> = [];
  const start = lines.findIndex((l) => /members?/i.test(l));
  for (const l of start < 0 ? [] : lines.slice(start + 1)) {
    // "1  DUMMY NAME   Husband   45"
    const m = /^\W*\d{1,2}[\s.)|]+([A-Za-z][A-Za-z .']+?)\s+(head|self|husband|wife|son|daughter|father|mother|brother|sister|grand\s?(?:son|daughter|father|mother)|(?:son|daughter|father|mother|brother|sister)[\s-]in[\s-]law|other)\b\D*(\d{1,3})?/i.exec(l);
    if (m) family.push({ full_name: clean(m[1]!), relationship: m[2]!.toLowerCase().replace(/^./, (c) => c.toUpperCase()), ...(m[3] && Number(m[3]) <= 120 ? { age: Number(m[3]) } : {}) });
  }
  const head = after(lines, /(?:name\s+of\s+(?:the\s+)?)?head(?:\s+of\s+(?:the\s+)?family)?(?:\s+name)?\s*[:;.\-]*/i, isName) ?? labelled(lines).name;
  return { number: number?.toUpperCase(), name_on_card: head, address: addressAfter(lines, /address\s*[:;.\-]*/i), ...(family.length ? { family } : {}) };
}

/** The check digit of the two lines at the bottom of a passport (ICAO Doc 9303). */
function mrzOk(field: string, digit: string): boolean {
  const v = (c: string) => (c === '<' ? 0 : /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55);
  return [...field].reduce((t, c, i) => t + v(c) * [7, 3, 1][i % 3]!, 0) % 10 === Number(digit);
}

function passport(lines: string[], text: string): CardDetails {
  const mrz = lines.map((l) => l.toUpperCase().replace(/\s/g, '').replace(/[«‹(]/g, '<'));
  const second = mrz.map((l) => /([A-Z][0-9O]{7}<)([0-9O])IND(\d{6})(\d)([MFX<])(\d{6})(\d)/.exec(l)).find(Boolean);
  const first = mrz.map((l) => /^P[A-Z<]IND([A-Z<]+)/.exec(l)).find(Boolean);
  const out: CardDetails = {};
  if (second) {
    const number = second[1]!.replace('<', '').replace(/(?<=^.*)O/g, (c, i: number) => (i === 0 ? c : '0'));
    if (mrzOk(`${number}<`, second[2]!.replace('O', '0'))) out.number = number;
    const day = (v: string, past: boolean) => {
      const yy = Number(v.slice(0, 2));
      const now = new Date().getFullYear() % 100;
      return readDate(`${v.slice(4)}/${v.slice(2, 4)}/${past && yy > now ? 1900 + yy : 2000 + yy}`) ?? undefined;
    };
    if (mrzOk(second[3]!, second[4]!)) out.date_of_birth = day(second[3]!, true);
    if (mrzOk(second[6]!, second[7]!)) out.valid_until = day(second[6]!, false);
  }
  if (first) {
    const [surname, given] = first[1]!.split('<<');
    const name = clean([given, surname].map((x) => (x ?? '').replace(/</g, ' ')).join(' ').replace(/\bK{3,}\b/g, ''));
    if (isName(name)) out.name_on_card = name;
  }
  out.number ??= /\b[A-Z]\d{7}\b/.exec(text.toUpperCase())?.[0];
  out.date_of_birth ??= dob(lines);
  if (!out.valid_until) {
    const i = lines.findIndex((l) => /expiry/i.test(l));
    if (i >= 0) out.valid_until = readDate(lines[i]!.replace(/.*expiry/i, '')) ?? readDate((lines[i + 1] ?? '').split(/\s{2,}/).at(-1) ?? '') ?? undefined;
  }
  return out;
}

const READERS: Record<SecondIdType, (lines: string[], text: string) => CardDetails> = { pan, voter_id: voter, driving_licence: licence, ration_card: ration, passport };

export function parseIdCard(type: SecondIdType, raw: string): CardDetails {
  const text = raw.replace(/[’‘`]/g, "'").replace(/\r/g, '');
  const found = READERS[type](text.split('\n').map((l) => l.trim()).filter(Boolean), text);
  return Object.fromEntries(Object.entries(found).filter(([, v]) => v !== undefined && v !== '')) as CardDetails;
}
