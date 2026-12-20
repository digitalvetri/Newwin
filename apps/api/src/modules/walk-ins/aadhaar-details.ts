/**
 * Reads the basic details printed in English on an Aadhaar card or e-Aadhaar letter (decision 0012).
 *
 * Input is OCR text. Every full Aadhaar number (12 digits) and VID (16 digits) is removed before
 * anything is parsed, so no returned value can hold one (rule 5). A field that cannot be read is
 * left out, never guessed: the agent types it. Tamil text is not read (rule 7, and the OCR runs
 * in English only).
 */
import { readRelative } from './aadhaar-qr-details';

export interface AadhaarAddress {
  door_number?: string;
  street?: string;
  area?: string;
  village?: string;
  city?: string;
  district?: string;
  state?: string;
  pin_code?: string;
  landmark?: string;
}

export interface AadhaarDetails {
  full_name?: string;
  date_of_birth?: string; // YYYY-MM-DD
  gender?: 'female' | 'male' | 'other';
  /** From "S/O" or "D/O" (father) and "W/O" (husband). "C/O" is never guessed. */
  father_name?: string;
  spouse_name?: string;
  address?: AadhaarAddress;
}

/** States and union territories of India, as printed on Aadhaar addresses. */
const STATES = [
  'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir',
  'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya',
  'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
  'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
];

/** Words of the card's printed headings and notes: a line holding one is never a name. */
const NOT_A_NAME = /\b(government|india|unique|identification|authority|aadhaa?r|enrol|enrolment|male|female|transgender|dob|birth|address|information|help|download|signature|digitally|signed|date|issue|issued|vid|mobile|details|proof|identity|citizenship|uidai|www|gov|to|your|my|card|letter|qr|code)\b/i;

/** Removes full Aadhaar numbers and VIDs, however they are spaced. */
export function stripIdNumbers(text: string): string {
  return text
    .replace(/\d{4}[ \t]?\d{4}[ \t]?\d{4}[ \t]?\d{4}/g, ' ')
    .replace(/\d{4}[ \t]?\d{4}[ \t]?\d{4}/g, ' ')
    .replace(/\d{12,}/g, ' ');
}

const clean = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '').trim();
const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

function isNameLine(line: string): boolean {
  const l = clean(line);
  if (l.length < 2 || l.length > 60) return false;
  if (!/^[A-Za-z][A-Za-z .']*$/.test(l)) return false;
  if (!/[A-Za-z]{2,}/.test(l)) return false;
  return !NOT_A_NAME.test(l);
}

function readDob(text: string): string | undefined {
  const m = /(?:DOB|D\.O\.B|Date of Birth)\s*[:\-]?\s*(\d{2})[/\-.](\d{2})[/\-.](\d{4})/i.exec(text);
  if (!m) return undefined;
  const [, d, mo, y] = m;
  const day = Number(d), month = Number(mo), year = Number(y);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return undefined;
  return `${y}-${mo}-${d}`;
}

function readGender(text: string): AadhaarDetails['gender'] {
  if (/\bFEMALE\b/i.test(text)) return 'female';
  if (/\bTRANSGENDER\b/i.test(text)) return 'other';
  if (/\bMALE\b/i.test(text)) return 'male';
  return undefined;
}

function readName(lines: string[]): string | undefined {
  // e-Aadhaar letter: the first English name line after "To".
  const to = lines.findIndex((l) => /^\s*To\s*$/i.test(l));
  if (to >= 0) {
    const n = lines.slice(to + 1, to + 5).find(isNameLine);
    if (n) return clean(n);
  }
  // Card front: the English name line just above the date of birth.
  const dob = lines.findIndex((l) => /(DOB|Date of Birth|Year of Birth)/i.test(l));
  if (dob > 0) {
    for (let i = dob - 1; i >= Math.max(0, dob - 3); i--) if (isNameLine(lines[i]!)) return clean(lines[i]!);
  }
  return undefined;
}

/** The address as one comma-separated string: the "Address:" block, or the letter's block after the name. */
function addressBlock(lines: string[], name: string | undefined): string | undefined {
  const start = lines.findIndex((l) => /^\s*Address\s*:?/i.test(l));
  let block: string[] = [];
  if (start >= 0) {
    block.push(lines[start]!.replace(/^\s*Address\s*:?/i, ''));
    for (let i = start + 1; i < lines.length && i < start + 10; i++) {
      block.push(lines[i]!);
      if (/\b[1-9]\d{5}\b/.test(lines[i]!)) break;
    }
  } else {
    const to = lines.findIndex((l) => /^\s*To\s*$/i.test(l));
    if (to < 0) return undefined;
    const from = name ? lines.findIndex((l, i) => i > to && clean(l) === name) : to;
    for (let i = from + 1; i < lines.length && i < from + 14; i++) {
      if (/^\s*Mobile\b/i.test(lines[i]!)) break;
      block.push(lines[i]!);
      if (/PIN\s*Code/i.test(lines[i]!)) break;
    }
  }
  // English text only: drop lines that OCR could not read as English (for example Tamil).
  block = block.map((l) => l.replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '')).filter((l) => l && /[A-Za-z0-9]/.test(l) && !/[^\x20-\x7E]/.test(l));
  // A line ending in a label ("DIST:") continues on the next line.
  const joined = block.reduce((acc, l) => (!acc ? l : /[:\-]$/.test(acc) ? `${acc} ${l}` : `${acc}, ${l}`), '').replace(/,\s*,/g, ',');
  return joined || undefined;
}

function readAddress(block: string): AadhaarAddress | undefined {
  const a: AadhaarAddress = {};
  let rest = ` ${block} `;
  const take = (re: RegExp): string | undefined => {
    const m = re.exec(rest);
    if (!m) return undefined;
    rest = rest.replace(m[0], ', ');
    return clean(m[1] ?? '') || undefined;
  };
  // Care-of (S/O, D/O, W/O, C/O) is a person, not part of the address.
  take(/\b[SDWC]\s*\/\s*O\s*[:\-]?\s*([^,]+)/i);
  const pin = take(/(?:PIN\s*Code\s*[:\-]?\s*|-\s*)([1-9]\d{5})\b/i) ?? take(/\b([1-9]\d{5})\b/);
  if (pin) a.pin_code = pin;
  const state = take(/\bState\s*[:\-]?\s*([^,]+)/i);
  const district = take(/\b(?:District|Dist)\b\s*[.:\-]?\s*([^,]+)/i);
  const vtc = take(/\bVTC\s*[:\-]?\s*([^,]+)/i);
  const po = take(/\bP\.?\s*O\.?\s*[:\-]\s*([^,]+)/i);
  const found = STATES.find((s) => new RegExp(`\\b${s.replace(/ /g, '\\s+')}\\b`, 'i').test(state ?? rest));
  if (found) {
    a.state = found;
    if (!state) rest = rest.replace(new RegExp(`\\b${found.replace(/ /g, '\\s+')}\\b`, 'i'), ', ');
  }
  if (district) a.district = titleCase(district);
  const parts = rest.split(',').map(clean).filter((p) => p && /[A-Za-z0-9]/.test(p));
  if (parts[0] && /\d/.test(parts[0]) && parts[0].length <= 20) a.door_number = parts.shift();
  if (parts[0]) a.street = parts.shift();
  if (parts.length) a.area = parts.join(', ').slice(0, 120);
  if (vtc) a.village = vtc;
  if (po && !a.area) a.area = po;
  else if (po) a.landmark = `PO ${po}`;
  a.city = vtc ?? (district ? titleCase(district) : undefined);
  for (const k of Object.keys(a) as (keyof AadhaarAddress)[]) if (!a[k]) delete a[k];
  return Object.keys(a).length ? a : undefined;
}

/** Parses OCR text of an Aadhaar card side or an e-Aadhaar page. */
export function parseAadhaarText(raw: string): AadhaarDetails {
  const text = stripIdNumbers(raw);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out: AadhaarDetails = {};
  const name = readName(lines);
  if (name) out.full_name = name;
  const dob = readDob(text);
  if (dob) out.date_of_birth = dob;
  const gender = readGender(text);
  if (gender) out.gender = gender;
  const block = addressBlock(lines, name);
  const careOf = block && /\b[SDW]\s*\/\s*O\b[^,]*/i.exec(block)?.[0];
  if (careOf) Object.assign(out, readRelative(careOf));
  const address = block ? readAddress(block) : undefined;
  if (address) out.address = address;
  return out;
}

/** Joins what the sides gave: the first side to read a field wins. */
export function mergeDetails(...all: AadhaarDetails[]): AadhaarDetails {
  const out: AadhaarDetails = {};
  for (const d of all) {
    out.full_name ??= d.full_name;
    out.date_of_birth ??= d.date_of_birth;
    out.gender ??= d.gender;
    out.father_name ??= d.father_name;
    out.spouse_name ??= d.spouse_name;
    if (d.address) out.address = { ...d.address, ...(out.address ?? {}) };
  }
  for (const k of Object.keys(out) as (keyof AadhaarDetails)[]) if (out[k] === undefined) delete out[k];
  return out;
}
