import type { AadhaarQrData } from './aadhaar-qr';
import type { AadhaarAddress, AadhaarDetails } from './aadhaar-details';

/**
 * Who the person is the child or spouse of, from "S/O: …", "D/O …" or "W/O …". "C/O" does not say
 * what the relation is, so it is never guessed.
 */
export function readRelative(careOf: string): { father_name?: string; spouse_name?: string } {
  const m = /^\s*([SDWH])\s*\/\s*O\b\s*[:.,-]*\s*(.+)$/i.exec(careOf);
  const name = m?.[2]?.replace(/\s+/g, ' ').replace(/[\s,.:;-]+$/, '').trim().slice(0, 100);
  if (!m || !name || name.length < 2 || /\d{4}/.test(name)) return {};
  return /[WH]/i.test(m[1]!) ? { spouse_name: name } : { father_name: name };
}

const GENDER = { F: 'female', M: 'male', T: 'other' } as const;

/** The QR's address in the parts a customer address has. Nothing is dropped: an over-long house number joins the street. */
function address(q: AadhaarQrData): AadhaarAddress {
  const a: AadhaarAddress = {};
  const put = (k: keyof AadhaarAddress, v: string, max: number) => {
    const t = v.replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '').slice(0, max);
    if (t) a[k] = t;
  };
  const longHouse = q.house.trim().length > 30;
  if (!longHouse) put('door_number', q.house, 30);
  put('street', [longHouse ? q.house : '', q.street].filter(Boolean).join(', '), 120);
  put('area', q.location || (q.street || longHouse ? '' : q.vtc), 120);
  put('village', q.vtc, 120);
  put('city', q.vtc || q.district, 80);
  put('district', q.district, 80);
  put('state', q.state, 80);
  if (/^[1-9]\d{5}$/.test(q.pincode)) a.pin_code = q.pincode;
  put('landmark', [q.landmark, q.postOffice ? `PO ${q.postOffice}` : ''].filter(Boolean).join(', '), 120);
  return a;
}

export function detailsFromQr(q: AadhaarQrData): AadhaarDetails {
  const gender = q.gender && GENDER[q.gender];
  return {
    full_name: q.name.replace(/\s+/g, ' ').trim().slice(0, 100),
    ...(q.dob ? { date_of_birth: q.dob } : {}),
    ...(gender ? { gender } : {}),
    ...readRelative(q.careOf),
    address: address(q),
  };
}

const letters = (s: string) => s.normalize('NFKD').replace(/[^\p{L}]/gu, '').toLowerCase();

/** The names of the walk-in's fields that differ from a genuine QR. Never the values. */
export function qrMismatch(q: AadhaarQrData, w: { full_name: string; date_of_birth: string; gender: string | null }): string[] {
  const out: string[] = [];
  if (letters(q.name) !== letters(w.full_name)) out.push('full_name');
  const dob = String(w.date_of_birth).slice(0, 10);
  if (q.dob ? q.dob !== dob : q.yearOfBirth === null || String(q.yearOfBirth) !== dob.slice(0, 4)) out.push('date_of_birth');
  const gender = q.gender && GENDER[q.gender];
  if (gender && w.gender && w.gender !== 'undisclosed' && w.gender !== gender) out.push('gender');
  return out;
}
