/**
 * UIDAI Aadhaar **Secure QR**: decoder and signature check (decision 0022). Ported from the owner's
 * MMGC-app KYC module (packages/modules/kyc). Runs on our own server: no network call, no paid API.
 *
 * Reference: UIDAI "Secure QR Code Specification" (Aadhaar offline verification; the 2019 secure-QR format and its
 * 2022 revision that adds the "V2" version field). Field order below is cross-checked against the open-source
 * anon-aadhaar implementation (npm @anon-aadhaar/core, `IdFields` / `extractPhoto`), which parses real V2 QRs.
 *
 * Reading the QR (both formats):
 *   1. The QR text is one big base-10 integer. Convert it to a big-endian byte array.
 *   2. Decompress it. The spec says GZip (1f 8b); some generators use a zlib stream (78 xx) — both are accepted.
 *   3. The last 256 bytes are the signature: RSA PKCS#1 v1.5 with SHA-256 ("SHA256withRSA", 2048-bit UIDAI key)
 *      over every byte before it (signedBytes = text fields + photo + hashes).
 *   4. The text fields are separated by byte 255 (0xFF), read as ISO-8859-1 (latin1), as UIDAI's reference readers do.
 *
 * Text field order — V2 to V5 (first field is the version). Checked against a genuine V5 card (7 Dec 2026); V2, V3 and
 * V5 also agree with the open-source itxshakil/aadhaar-offline reader. V6 (first seen on an e-Aadhaar downloaded on
 * 11 Dec 2026, not documented anywhere) is read as V5, with any extra fields before the photo skipped, and only when
 * every fixed field looks right and the photo is found (checkV6). Any other version is rejected as CORRUPT until
 * its layout is known, and so is a V3+ QR whose photo does not start where this layout says:
 *   0 version · 1 email/mobile indicator · 2 reference id · 3 name · 4 date of birth · 5 gender · 6 care of
 *   7 district · 8 landmark · 9 house · 10 location · 11 pincode · 12 post office · 13 state · 14 street
 *   15 sub-district · 16 VTC · 17 mobile (last 4 digits, or masked "XXXXXX1234") → the photo starts after the 18th 0xFF
 * Oldest secure format (no version field): the same list without "version" and without "last 4 of mobile",
 *   i.e. 0 indicator · 1 reference id · 2 name … 15 VTC                       → the photo starts after the 16th 0xFF
 *
 * Email/mobile indicator: 0 = neither, 1 = email only, 2 = mobile only, 3 = both.
 * A versioned QR has no hashes: its photo runs up to the signature (they are read only if the photo ends before them).
 * In the oldest format, after the photo come the 32-byte SHA-256 hashes, ending right before the signature:
 *   3 → […photo][email hash 32][mobile hash 32][signature 256];  2 → […photo][mobile hash][sig];  1 → […photo][email hash][sig]
 *
 * Reference id = last 4 digits of the Aadhaar number + a timestamp (YYYYMMDDHHMMSSsss). So the first 4 characters are
 * the Aadhaar "last 4" (stored as walk_ins.aadhaar_last4). The full Aadhaar number is NOT in the Secure QR.
 *
 * Dates are DD-MM-YYYY (DD/MM/YYYY also accepted). Gender is M / F / T.
 * The photo is JPEG 2000 (a raw J2K codestream or a JP2 file) — converted in aadhaar-photo.ts.
 *
 * The oldest Aadhaar QR (before 2018) is plain, unsigned XML (`<PrintLetterBarcodeData uid=… />`) and carries the
 * FULL Aadhaar number: it is recognised (OLD_XML_QR) and never parsed, logged or returned.
 */
import { X509Certificate, createPublicKey, verify as cryptoVerify, type KeyObject } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, inflateSync } from 'node:zlib';

/** Decoded Secure QR text fields (UIDAI Secure QR V2+; 0xFF-delimited after decompression). */
export interface AadhaarQrData {
  /** 'V2' … 'V6' (from the first field); null for the oldest secure format. */
  version: string | null;
  /** Reference id: last 4 Aadhaar digits + timestamp. Never the full Aadhaar number. */
  referenceId: string;
  /** First 4 characters of referenceId (stored as walk_ins.aadhaar_last4). */
  aadhaarLast4: string;
  /**
   * YYYY-MM-DD the QR was made (printed or downloaded): the date part of the reference id's timestamp. Null when it is
   * not a real date between 2010 and today. An old date is not wrong (Aadhaar never expires) but the details may be
   * out of date, so staff see it.
   */
  qrMadeOn: string | null;
  name: string;
  /** YYYY-MM-DD, or null if the QR has an unreadable date (or only a year). */
  dob: string | null;
  /**
   * Year of birth: from the full date, or from a year-only DOB field ("1980" — UIDAI prints only the year for some
   * residents). Null when neither is readable or the year is implausible (before 1900 or in the future).
   */
  yearOfBirth: number | null;
  /** 'M' | 'F' | 'T' as printed. */
  gender: 'M' | 'F' | 'T' | null;
  careOf: string;
  house: string;
  street: string;
  landmark: string;
  location: string;
  vtc: string;
  postOffice: string;
  subDistrict: string;
  district: string;
  state: string;
  pincode: string;
  /** Address composed from the parts above, in Indian postal order. */
  address: string;
  /** True when the QR carries a mobile hash (email/mobile indicator 2 or 3). */
  hasMobileHash: boolean;
  /** True when the QR carries an email hash (email/mobile indicator 1 or 3). */
  hasEmailHash: boolean;
}

export interface AadhaarQrDecoded {
  data: AadhaarQrData;
  /** JPEG 2000 photo bytes from the QR (converted in aadhaar-photo.ts); null if absent. */
  photoJp2: Uint8Array | null;
  /** SHA-256 mobile hash (hex) when present. */
  mobileHashHex: string | null;
  /** Bytes covered by the signature and the 256-byte RSA signature itself. */
  signedBytes: Uint8Array;
  signature: Uint8Array;
}

export type AadhaarQrSignature = 'VALID' | 'INVALID';

export type AadhaarQrResult =
  | { ok: true; decoded: AadhaarQrDecoded; signature: AadhaarQrSignature }
  /** NOT_SECURE_QR: not a big-decimal Secure QR; OLD_XML_QR: the old unsigned XML QR; CORRUPT: decode/decompress failed. */
  | { ok: false; reason: AadhaarQrErrorCode; step: string | null };

export type AadhaarQrErrorCode = 'NOT_SECURE_QR' | 'OLD_XML_QR' | 'CORRUPT';

/** Thrown by decodeSecureQr. The message never contains any of the QR's data. */
export class AadhaarQrError extends Error {
  /** step: where the reading stopped (a layout word such as 'version V6'), never any of the QR's data. */
  constructor(readonly code: AadhaarQrErrorCode, message: string, readonly step: string | null = null) {
    super(message);
    this.name = 'AadhaarQrError';
  }
}

/** A QR holds at most 7,089 digits; anything much longer is not a QR's text. */
export const MAX_QR_TEXT_LENGTH = 8_000;
/** Decompressed Secure QR payloads are a few KB; cap the inflate output so a crafted stream cannot balloon. */
const MAX_DECOMPRESSED_BYTES = 64 * 1024;
const SIGNATURE_BYTES = 256;
const HASH_BYTES = 32;
const DELIMITER = 0xff;

const TEXT_FIELDS = [
  'indicator', 'referenceId', 'name', 'dob', 'gender', 'careOf', 'district', 'landmark', 'house', 'location',
  'pincode', 'postOffice', 'state', 'street', 'subDistrict', 'vtc',
] as const;
type TextField = (typeof TEXT_FIELDS)[number];

const corrupt = (step: string) => new AadhaarQrError('CORRUPT', 'The Aadhaar QR could not be read completely. Scan it again.', step);
const notSecure = () => new AadhaarQrError('NOT_SECURE_QR', 'This QR code is not an Aadhaar Secure QR.');

function looksLikeOldXml(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith('<') && /PrintLetterBarcodeData|<\?xml/i.test(t.slice(0, 200));
}

function bigDecimalToBytes(text: string): Buffer {
  let hex = BigInt(text).toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  return Buffer.from(hex, 'hex');
}

function decompress(bytes: Buffer): Buffer {
  const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const zlib = bytes.length > 1 && (bytes[0]! & 0x0f) === 8 && ((bytes[0]! << 8) | bytes[1]!) % 31 === 0;
  if (!gzip && !zlib) throw notSecure();
  try {
    const opts = { maxOutputLength: MAX_DECOMPRESSED_BYTES };
    return gzip ? gunzipSync(bytes, opts) : inflateSync(bytes, opts);
  } catch {
    throw corrupt('decompress');
  }
}

/** Splits the first `count` 0xFF-delimited fields; returns them and the offset just after the last delimiter. */
function splitFields(bytes: Uint8Array, count: number): { fields: string[]; rest: number } {
  const fields: string[] = [];
  let start = 0;
  for (let i = 0; i < count; i++) {
    const end = bytes.indexOf(DELIMITER, start);
    if (end < 0) throw corrupt('fields');
    fields.push(Buffer.from(bytes.buffer, bytes.byteOffset + start, end - start).toString('latin1').trim());
    start = end + 1;
  }
  return { fields, rest: start };
}

/** V6 is new: a QR that is cut short is reported with its shape, so IT can see how the layout differs. */
function splitFieldsFor(version: string | null, bytes: Uint8Array, count: number): { fields: string[]; rest: number } {
  try {
    return splitFields(bytes, count);
  } catch (e) {
    if (version === 'V6') throw corrupt(`V6 ${layoutShape(bytes)}`);
    throw e;
  }
}

/** Where the JPEG 2000 photo starts: right after a delimiter, at or after `from`; -1 when there is none. */
function photoStart(bytes: Uint8Array, from: number): number {
  for (let i = Math.max(1, from); i < bytes.length - 8; i++) {
    if (bytes[i - 1] === DELIMITER && isJpeg2000(bytes.subarray(i, i + 8))) return i;
  }
  return -1;
}

/**
 * The kinds of the fields, never what they say: d21 = 21 digits, date, text, masked, - = empty; then the photo.
 * The log shows it for a new layout the app cannot read yet.
 */
export function layoutShape(bytes: Uint8Array): string {
  const photo = photoStart(bytes, 1);
  const kinds: string[] = [];
  for (let at = 0; kinds.length < 30 && at < (photo < 0 ? bytes.length : photo);) {
    const end = bytes.indexOf(DELIMITER, at);
    if (end < 0) break;
    const t = Buffer.from(bytes.subarray(at, end)).toString('latin1').trim();
    kinds.push(t === '' ? '-' : /^\d+$/.test(t) ? `d${t.length}` : /^\d{2}[-/]\d{2}[-/]\d{4}$/.test(t) ? 'date'
      : /^[MFT]$/i.test(t) ? 'gender' : /^[X*]+\d+$/i.test(t) ? 'masked' : /\p{Cc}/u.test(t) ? 'bytes' : 'text');
    at = end + 1;
  }
  return `${kinds.join(' ')} | ${photo < 0 ? 'no photo' : 'photo'}`;
}

/** V6: the fields that have a fixed form must have it, and the photo must follow. Returns where the photo starts. */
function checkV6(bytes: Uint8Array, fields: string[], rest: number): number {
  const [, indicator = '', reference = '', name = '', dob = '', gender = '', , , , , , pincode = ''] = fields;
  const start = photoStart(bytes, rest);
  const right = /^[0-3]$/.test(indicator) && /^\d{12,}$/.test(reference) && /\p{L}/u.test(name) && !/\d/.test(name)
    && (parseDob(dob) !== null || /^\d{4}$/.test(dob)) && /^[MFT]$/i.test(gender) && /^\d{6}$/.test(pincode) && start >= 0;
  if (!right) throw corrupt(`V6 ${layoutShape(bytes)}`);
  return start;
}

function parseDob(raw: string): string | null {
  const m = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(raw);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const iso = `${yyyy}-${mm}-${dd}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

function parseYearOfBirth(raw: string, dob: string | null): number | null {
  const y = dob ? Number(dob.slice(0, 4)) : /^\d{4}$/.test(raw.trim()) ? Number(raw.trim()) : null;
  return y !== null && y >= 1900 && y <= new Date().getUTCFullYear() ? y : null;
}

function parseGender(raw: string): AadhaarQrData['gender'] {
  const g = raw.trim().toUpperCase();
  return g === 'M' || g === 'F' || g === 'T' ? g : null;
}

/** House, street, landmark, locality, VTC, post office, sub-district, district, state - PIN; empty and repeated parts dropped. */
function composeAddress(f: Record<TextField, string>): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const p of [f.house, f.street, f.landmark, f.location, f.vtc, f.postOffice, f.subDistrict, f.district, f.state]) {
    const key = p.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    parts.push(p.trim());
  }
  const head = parts.join(', ');
  return f.pincode ? (head ? `${head} - ${f.pincode}` : f.pincode) : head;
}

/** A raw JPEG 2000 codestream (SOC + SIZ markers) or a JP2 file. */
function isJpeg2000(b: Uint8Array): boolean {
  const head = Buffer.from(b.subarray(0, 8)).toString('hex');
  return head.startsWith('ff4fff51') || head === '0000000c6a502020';
}

/** True when there is no photo, or it ends (JPEG 2000 end marker FF D9) exactly at `end`. */
function photoEndsAt(bytes: Uint8Array, start: number, end: number): boolean {
  return end === start || (end > start + 2 && bytes[end - 2] === 0xff && bytes[end - 1] === 0xd9);
}

/**
 * The date a Secure QR was made, from its reference id (last 4 + YYYYMMDDHHMMSSsss). Null unless the 8 digits after
 * the last 4 form a real calendar date from 2010 (Aadhaar's start) up to `today` (+1 day for time zones).
 */
export function qrMadeOnFromReferenceId(referenceId: string, today: Date = new Date()): string | null {
  const m = /^\d{4}(\d{4})(\d{2})(\d{2})/.exec(referenceId);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  if (y < 2010 || date.getTime() > today.getTime() + 86_400_000) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** big decimal string -> bytes -> gunzip -> fields. Throws on malformed input. Pure. */
export function decodeSecureQr(qrText: string): AadhaarQrDecoded {
  if (typeof qrText !== 'string') throw notSecure();
  if (looksLikeOldXml(qrText)) {
    throw new AadhaarQrError('OLD_XML_QR', 'This is the old Aadhaar QR, which cannot be verified. Use a newer Aadhaar print or the mAadhaar app.');
  }
  if (qrText.length > MAX_QR_TEXT_LENGTH + 64) throw notSecure(); // bound the work before any regex/BigInt
  const text = qrText.trim();
  if (text.length > MAX_QR_TEXT_LENGTH || !/^\d+$/.test(text)) throw notSecure();

  const payload = decompress(bigDecimalToBytes(text));
  if (payload.length <= SIGNATURE_BYTES) throw corrupt('length');
  const signedBytes = new Uint8Array(payload.subarray(0, payload.length - SIGNATURE_BYTES));
  const signature = new Uint8Array(payload.subarray(payload.length - SIGNATURE_BYTES));

  // Version field present? ("V2", "V3" …). The oldest format starts directly with the indicator digit.
  const firstEnd = signedBytes.indexOf(DELIMITER);
  if (firstEnd < 0) throw corrupt('first field');
  const first = Buffer.from(signedBytes.subarray(0, firstEnd)).toString('latin1').trim();
  const isVersion = /^V\d{1,3}$/i.test(first);
  if (isVersion && !/^V[2-6]$/i.test(first)) throw corrupt(`version ${first}`); // only these layouts are known
  const version = isVersion ? first.toUpperCase() : null;
  const count = version ? TEXT_FIELDS.length + 2 : TEXT_FIELDS.length; // + version + last 4 of mobile
  const split = splitFieldsFor(version, signedBytes, count);
  const { fields } = split;
  const rest = version === 'V6' ? checkV6(signedBytes, fields, split.rest) : split.rest;
  const values = version ? fields.slice(1, 1 + TEXT_FIELDS.length) : fields;
  const f = Object.fromEntries(TEXT_FIELDS.map((k, i) => [k, values[i] ?? ''])) as Record<TextField, string>;

  if (!/^[0-3]$/.test(f.indicator)) throw corrupt('indicator');
  if (!/^\d{4}/.test(f.referenceId)) throw corrupt('reference');
  const indicator = Number(f.indicator);
  const indicated = HASH_BYTES * ((indicator & 1) + ((indicator & 2) >> 1));
  const hashed = !version || photoEndsAt(signedBytes, rest, signedBytes.length - indicated);
  const hasEmailHash = hashed && (indicator & 1) === 1;
  const hasMobileHash = hashed && (indicator & 2) === 2;
  const hashBytes = hashed ? indicated : 0;
  const photoEnd = signedBytes.length - hashBytes;
  if (photoEnd < rest) throw corrupt('photo end');
  if (version && version !== 'V2' && photoEnd > rest && !isJpeg2000(signedBytes.subarray(rest))) throw corrupt(`photo start ${version}`);
  const mobileHashHex = hasMobileHash
    ? Buffer.from(signedBytes.subarray(signedBytes.length - HASH_BYTES)).toString('hex')
    : null;

  return {
    data: {
      version,
      referenceId: f.referenceId,
      aadhaarLast4: f.referenceId.slice(0, 4),
      qrMadeOn: qrMadeOnFromReferenceId(f.referenceId),
      name: f.name,
      dob: parseDob(f.dob),
      yearOfBirth: parseYearOfBirth(f.dob, parseDob(f.dob)),
      gender: parseGender(f.gender),
      careOf: f.careOf,
      house: f.house,
      street: f.street,
      landmark: f.landmark,
      location: f.location,
      vtc: f.vtc,
      postOffice: f.postOffice,
      subDistrict: f.subDistrict,
      district: f.district,
      state: f.state,
      pincode: f.pincode,
      address: composeAddress(f),
      hasMobileHash,
      hasEmailHash,
    },
    photoJp2: photoEnd > rest ? signedBytes.slice(rest, photoEnd) : null,
    mobileHashHex,
    signedBytes,
    signature,
  };
}

function rsaKey(pem: string): KeyObject | null {
  try {
    const key = createPublicKey(pem); // accepts an X.509 certificate PEM or a SPKI/PKCS#1 public key PEM
    return key.asymmetricKeyType === 'rsa' ? key : null;
  } catch {
    return null;
  }
}

/** RSA-SHA256 over signedBytes with any of the given PEM certificates / public keys. Pure. */
export function verifySecureQrSignature(decoded: AadhaarQrDecoded, certificatesPem: readonly string[]): AadhaarQrSignature {
  if (decoded.signature.length !== SIGNATURE_BYTES) return 'INVALID';
  for (const pem of certificatesPem) {
    const key = rsaKey(pem);
    if (!key) continue;
    try {
      if (cryptoVerify('sha256', decoded.signedBytes, key, decoded.signature)) return 'VALID';
    } catch {
      // a key of the wrong size etc. — try the next certificate
    }
  }
  return 'INVALID';
}

/**
 * UIDAI's published Secure QR certificates (see uidai-certs/README.md). Expired ones stay: a card
 * printed while a certificate was in use still carries its signature. A file that cannot be read
 * stops the process (rule 8): a missing certificate would turn genuine cards into "not genuine".
 */
export function loadUidaiCertificates(dir: string = join(__dirname, 'uidai-certs')): string[] {
  const files = readdirSync(dir).filter((f) => f.endsWith('.cer')).sort();
  if (files.length === 0) throw new Error(`No UIDAI certificates in ${dir}`);
  return files.map((f) => new X509Certificate(readFileSync(join(dir, f))).toString());
}

/** decode + verify in one step; never throws for bad input (returns ok:false). */
export function readAadhaarQr(qrText: string, certificatesPem: readonly string[]): AadhaarQrResult {
  let decoded: AadhaarQrDecoded;
  try {
    decoded = decodeSecureQr(qrText);
  } catch (e) {
    if (!(e instanceof AadhaarQrError)) throw e;
    return { ok: false, reason: e.code, step: e.step };
  }
  return { ok: true, decoded, signature: verifySecureQrSignature(decoded, certificatesPem) };
}
