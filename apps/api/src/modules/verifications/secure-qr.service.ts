import { Inject, Injectable, Logger } from '@nestjs/common';
import { gunzipSync, inflateRawSync, inflateSync } from 'node:zlib';
import type { RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, invalid, notFound } from '../../common/errors';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import type { UidaiDemographics } from './uidai.service';

export interface SecureQrResult {
  verification_id: string;
  demographics: UidaiDemographics;
  signature_verified: boolean;
  signature_warning: string | null;
}

@Injectable()
export class SecureQrService {
  private readonly log = new Logger('SecureQr');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
  ) {}

  async submit(
    ctx: RequestContext,
    b: { customer_id: string; consent_id: string; qr_data: string },
  ): Promise<SecureQrResult> {
    const principal = ctx.principal!;
    if ((await this.scope.customerAccess(principal, b.customer_id)) !== 'full') throw notFound();

    const consent = await this.db
      .selectFrom('consent_records')
      .select(['id', 'customer_id', 'purpose', 'withdrawn_at', 'expires_at'])
      .where('id', '=', b.consent_id)
      .executeTakeFirst();
    if (!consent || consent.customer_id !== b.customer_id || consent.purpose !== 'aadhaar_verification' || consent.withdrawn_at || (consent.expires_at && consent.expires_at < new Date())) {
      throw new AppError(422, 'consent_required', { detail: 'An active aadhaar_verification consent is required' });
    }

    const demographics = this.parseQr(b.qr_data);
    const signatureOk = false; // RSA-SHA256 verification against UIDAI cert not wired yet.
    const signatureWarning =
      'This build does not verify the UIDAI RSA signature embedded in the Secure QR. The demographics are extracted from the signed payload but the signature has not been checked against the UIDAI public cert. Wire the verifier in before trusting this for real customers.';

    const row = await this.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('verifications')
        .select(['id'])
        .where('customer_id', '=', b.customer_id)
        .where('verification_type', '=', 'aadhaar')
        .where('subject_document_id', 'is', null)
        .orderBy('created_at', 'desc')
        .forUpdate()
        .executeTakeFirst();
      const base = {
        consent_id: b.consent_id,
        method: 'provider_api' as const,
        status: 'verified' as const,
        reviewed_by: principal.userId,
        reviewed_at: new Date(),
        review_remarks: 'Aadhaar Secure QR captured; signature verification stubbed in this build',
        updated_at: new Date(),
      };
      const inserted = existing
        ? await trx.updateTable('verifications').set(base).where('id', '=', existing.id).returning(['id']).executeTakeFirstOrThrow()
        : await trx
            .insertInto('verifications')
            .values({ customer_id: b.customer_id, verification_type: 'aadhaar', subject_document_id: null, ...base })
            .returning(['id'])
            .executeTakeFirstOrThrow();
      await this.audit.write(
        ctx,
        {
          action: 'verification.aadhaar_secure_qr',
          entityType: 'verification',
          entityId: inserted.id,
          after: { reference_id: demographics.reference_id, aadhaar_last_4: demographics.aadhaar_last_4, signature_verified: signatureOk },
        },
        trx,
      );
      return inserted;
    });

    this.log.log(`Secure QR applied for customer ${b.customer_id} (signature verification stubbed)`);
    return { verification_id: row.id, demographics, signature_verified: signatureOk, signature_warning: signatureWarning };
  }

  /** Decode Secure QR → gunzip → split 0xFF fields → demographics. */
  private parseQr(raw: string): UidaiDemographics {
    const trimmed = raw.trim();
    // Older Aadhaar cards (pre-2018) carry a plain unsigned XML QR instead of the Secure QR.
    if (trimmed.startsWith('<')) return this.parsePlainXmlQr(trimmed);
    const compact = trimmed.replace(/\s+/g, '');
    const bytes = this.decodePayload(compact);
    const inflated = this.inflateAny(bytes);
    const parts = this.splitByFF(inflated);
    if (parts.length < 10) throw invalid('qr_data', 'The QR payload does not look like an Aadhaar Secure QR');

    // UIDAI Secure QR V2 field order (strings separated by 0xFF after a short header byte).
    // The first entry is the email/mobile presence flag; the rest are text fields, then photo + signature.
    // Different card generations pad the header slightly differently, so we tolerate one or two leading bytes.
    const offset = this.findFieldOffset(parts);
    const str = (i: number) => {
      const p = parts[offset + i];
      return p && p.length ? this.utf8(p).trim() : null;
    };
    const referenceId = str(0);
    const name = str(1) ?? '';
    const dobRaw = str(2) ?? '';
    const genderRaw = (str(3) ?? '').toUpperCase();
    const careOf = str(4);
    const district = str(5);
    const landmark = str(6);
    const house = str(7);
    const location = str(8);
    const pinCode = str(9);
    const postOffice = str(10);
    const state = str(11);
    const street = str(12);
    const subdistrict = str(13);
    const vtc = str(14);

    // Everything after the text fields is the photo + signature block. Find a JPEG magic (FF D8 FF).
    const tail = this.concatFrom(parts, offset + 15);
    const photoStart = this.findJpegStart(tail);
    const photoEnd = photoStart >= 0 ? this.findJpegEnd(tail, photoStart) : -1;
    const photoBytes = photoStart >= 0 && photoEnd > photoStart ? tail.subarray(photoStart, photoEnd + 2) : null;
    const photoBase64 = photoBytes ? photoBytes.toString('base64') : null;

    const last4 = referenceId ? referenceId.slice(0, 4).replace(/\D/g, '').padStart(4, '0') : '';

    const gender: UidaiDemographics['gender'] = genderRaw === 'F' ? 'female' : genderRaw === 'M' ? 'male' : genderRaw === 'T' || genderRaw === 'O' ? 'other' : null;

    return {
      full_name: name,
      date_of_birth: this.toIsoDate(dobRaw),
      gender,
      father_name: careOf ? careOf.replace(/^(S\/O|C\/O|D\/O|W\/O)\s*/i, '').trim() : null,
      aadhaar_last_4: last4,
      reference_id: referenceId,
      address: {
        care_of: careOf,
        house,
        street,
        landmark,
        locality: location ?? postOffice,
        vtc,
        subdistrict,
        district,
        state,
        country: 'India',
        pin_code: pinCode,
      },
      photo_data_url: photoBase64 ? `data:image/jpeg;base64,${photoBase64}` : null,
    };
  }

  /** Plain-XML QR on pre-2018 Aadhaar cards. Unsigned; demographics only. */
  private parsePlainXmlQr(xml: string): UidaiDemographics {
    const attr = (name: string): string | null => {
      const m = xml.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i'));
      return m && m[1] ? m[1] : null;
    };
    const uid = (attr('uid') ?? '').replace(/\D/g, '');
    const last4 = uid.slice(-4).padStart(4, '0');
    const genderRaw = (attr('gender') ?? '').toUpperCase();
    const gender: UidaiDemographics['gender'] = genderRaw === 'F' ? 'female' : genderRaw === 'M' ? 'male' : genderRaw === 'T' || genderRaw === 'O' ? 'other' : null;
    const careOf = attr('co');
    return {
      full_name: (attr('name') ?? '').trim(),
      date_of_birth: this.toIsoDate(attr('dob') ?? attr('yob') ?? ''),
      gender,
      father_name: careOf ? careOf.replace(/^(S\/O|C\/O|D\/O|W\/O)\s*/i, '').trim() : null,
      aadhaar_last_4: last4,
      reference_id: null,
      address: {
        care_of: careOf,
        house: attr('house'),
        street: attr('street'),
        landmark: attr('lm') ?? attr('landmark'),
        locality: attr('loc') ?? attr('po'),
        vtc: attr('vtc'),
        subdistrict: attr('subdist'),
        district: attr('dist'),
        state: attr('state'),
        country: 'India',
        pin_code: attr('pc'),
      },
      photo_data_url: null,
    };
  }

  /** Secure QR is usually a long base-10 number. Older variants may be base-64. */
  private decodePayload(input: string): Buffer {
    if (/^\d+$/.test(input)) {
      try {
        const n = BigInt(input);
        return this.bigIntToBytes(n);
      } catch {
        throw invalid('qr_data', 'The QR number could not be decoded');
      }
    }
    try {
      return Buffer.from(input, 'base64');
    } catch {
      throw invalid('qr_data', 'The QR data is neither base-10 nor base-64');
    }
  }

  private bigIntToBytes(n: bigint): Buffer {
    const hex = n.toString(16);
    const padded = hex.length % 2 === 0 ? hex : `0${hex}`;
    return Buffer.from(padded, 'hex');
  }

  private inflateAny(buf: Buffer): Buffer {
    const tries = [
      () => gunzipSync(buf),
      () => inflateSync(buf),
      () => inflateRawSync(buf),
    ];
    for (const t of tries) {
      try { return t(); } catch { /* next */ }
    }
    throw invalid('qr_data', 'The QR payload is not a valid gzip / zlib stream');
  }

  private splitByFF(buf: Buffer): Buffer[] {
    const out: Buffer[] = [];
    let start = 0;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] === 0xff) {
        out.push(buf.subarray(start, i));
        start = i + 1;
      }
    }
    if (start <= buf.length) out.push(buf.subarray(start));
    return out;
  }

  private findFieldOffset(parts: Buffer[]): number {
    // The first part is usually a 1-2 byte header (email/mobile flag + separator), after which
    // the reference-id is the next printable UTF-8 string of length >= 8.
    for (let i = 0; i < Math.min(parts.length, 4); i++) {
      const p = parts[i];
      if (!p) continue;
      if (p.length >= 8 && this.looksAscii(p)) return i;
    }
    return 1;
  }

  private looksAscii(buf: Buffer): boolean {
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i]!;
      if (b < 0x20 || b > 0x7e) return false;
    }
    return true;
  }

  private utf8(buf: Buffer): string {
    try { return buf.toString('utf-8'); } catch { return ''; }
  }

  private concatFrom(parts: Buffer[], start: number): Buffer {
    const slices: Buffer[] = [];
    for (let i = start; i < parts.length; i++) {
      slices.push(parts[i]!);
      if (i < parts.length - 1) slices.push(Buffer.from([0xff]));
    }
    return Buffer.concat(slices);
  }

  private findJpegStart(buf: Buffer): number {
    for (let i = 0; i < buf.length - 2; i++) {
      if (buf[i] === 0xff && buf[i + 1] === 0xd8 && buf[i + 2] === 0xff) return i;
    }
    return -1;
  }

  private findJpegEnd(buf: Buffer, from: number): number {
    for (let i = from + 2; i < buf.length - 1; i++) {
      if (buf[i] === 0xff && buf[i + 1] === 0xd9) return i;
    }
    return buf.length - 2;
  }

  private toIsoDate(raw: string): string {
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    const m = raw.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
    if (m) return `${m[3]}-${m[2]}-${m[1]}`;
    const m2 = raw.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
    if (m2) return `${m2[1]}-${m2[2]}-${m2[3]}`;
    return raw;
  }
}
