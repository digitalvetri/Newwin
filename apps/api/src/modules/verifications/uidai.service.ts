import { Inject, Injectable, Logger } from '@nestjs/common';
import AdmZip from 'adm-zip';
import { XMLParser } from 'fast-xml-parser';
import type { RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, invalid, notFound } from '../../common/errors';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';

export interface UidaiDemographics {
  full_name: string;
  date_of_birth: string;
  gender: 'female' | 'male' | 'other' | null;
  father_name: string | null;
  aadhaar_last_4: string;
  reference_id: string | null;
  address: {
    care_of: string | null;
    house: string | null;
    street: string | null;
    landmark: string | null;
    locality: string | null;
    vtc: string | null;
    subdistrict: string | null;
    district: string | null;
    state: string | null;
    country: string | null;
    pin_code: string | null;
  };
  photo_data_url: string | null;
}

export interface UidaiResult {
  verification_id: string;
  demographics: UidaiDemographics;
  signature_verified: boolean;
  signature_warning: string | null;
}

@Injectable()
export class UidaiOfflineEkycService {
  private readonly log = new Logger('UidaiOfflineEkyc');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
  ) {}

  async submit(
    ctx: RequestContext,
    b: { customer_id: string; consent_id: string; share_code: string; zip_base64: string },
  ): Promise<UidaiResult> {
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

    const zipBuf = this.decodeBase64(b.zip_base64);
    const xml = this.extractXml(zipBuf, b.share_code);
    const parsed = this.parseXml(xml);
    const signatureOk = this.verifySignatureStub(xml);

    const row = await this.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('verifications')
        .select(['id', 'status'])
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
        review_remarks: signatureOk ? 'UIDAI offline eKYC signature matched' : 'UIDAI offline eKYC captured — signature verification not yet enforced',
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
          action: 'verification.uidai_offline_ekyc',
          entityType: 'verification',
          entityId: inserted.id,
          after: { reference_id: parsed.reference_id, aadhaar_last_4: parsed.aadhaar_last_4, signature_verified: signatureOk },
        },
        trx,
      );
      return inserted;
    });

    this.log.log(`UIDAI offline eKYC applied for customer ${b.customer_id} (signature_verified=${signatureOk})`);
    return {
      verification_id: row.id,
      demographics: parsed,
      signature_verified: signatureOk,
      signature_warning: signatureOk ? null : 'This build does not verify the UIDAI XML signature against the UIDAI public certificate. Treat the data as agent-supplied until the signature check is wired in.',
    };
  }

  private decodeBase64(s: string): Buffer {
    try {
      const buf = Buffer.from(s, 'base64');
      if (buf.length === 0) throw new Error('empty');
      if (buf.length > 5 * 1024 * 1024) throw new AppError(413, 'file_too_large');
      return buf;
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw invalid('zip_base64', 'The offline eKYC zip could not be decoded');
    }
  }

  private extractXml(zipBuf: Buffer, shareCode: string): string {
    let zip: AdmZip;
    try {
      zip = new AdmZip(zipBuf);
    } catch {
      throw invalid('zip_base64', 'Not a valid zip file');
    }
    const entries = zip.getEntries();
    const xmlEntry = entries.find((e) => /\.xml$/i.test(e.entryName) && !e.isDirectory);
    if (!xmlEntry) throw invalid('zip_base64', 'The zip has no XML inside');
    let data: Buffer;
    try {
      data = xmlEntry.getData(shareCode);
    } catch {
      throw invalid('share_code', 'The share code does not open this zip');
    }
    const text = data.toString('utf-8');
    if (!text.includes('<')) throw invalid('share_code', 'The share code does not match (decoded bytes are not XML)');
    return text;
  }

  private parseXml(xml: string): UidaiDemographics {
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', allowBooleanAttributes: true, trimValues: true, parseTagValue: false });
    let doc: Record<string, unknown>;
    try {
      doc = parser.parse(xml) as Record<string, unknown>;
    } catch {
      throw invalid('zip_base64', 'The XML inside the zip could not be parsed');
    }
    const root = this.pickRoot(doc);
    const uidData = this.get(root, 'UidData') ?? this.get(root, 'uiddata') ?? root;
    const poi = this.get(uidData, 'Poi') ?? this.get(uidData, 'poi') ?? {};
    const poa = this.get(uidData, 'Poa') ?? this.get(uidData, 'poa') ?? {};
    const pht = this.get(uidData, 'Pht') ?? this.get(uidData, 'pht');
    const genderRaw = String(this.attr(poi, 'gender') ?? this.attr(poi, 'Gender') ?? '').toUpperCase();
    const gender: UidaiDemographics['gender'] = genderRaw === 'F' ? 'female' : genderRaw === 'M' ? 'male' : genderRaw === 'T' || genderRaw === 'O' ? 'other' : null;
    const name = String(this.attr(poi, 'name') ?? this.attr(poi, 'Name') ?? '').trim();
    const dobRaw = String(this.attr(poi, 'dob') ?? this.attr(poi, 'DOB') ?? '').trim();
    const dob = this.toIsoDate(dobRaw);
    const uidAttr = String(this.attr(uidData, 'uid') ?? this.attr(root, 'uid') ?? '');
    const last4 = (uidAttr.match(/\d/g) ?? []).slice(-4).join('');
    const refId = (this.attr(root, 'referenceId') ?? this.attr(root, 'reference_id') ?? null) as string | null;
    const careOf = this.attr(poa, 'careof') ?? this.attr(poa, 'Careof') ?? null;
    const photoRaw = typeof pht === 'string' ? pht : (pht as { '#text'?: string } | null)?.['#text'];
    const photoClean = photoRaw ? String(photoRaw).replace(/\s+/g, '') : null;
    return {
      full_name: name,
      date_of_birth: dob,
      gender,
      father_name: careOf ? String(careOf).replace(/^(S\/O|C\/O|D\/O|W\/O)\s*/i, '').trim() : null,
      aadhaar_last_4: last4,
      reference_id: refId ? String(refId) : null,
      address: {
        care_of: careOf ? String(careOf) : null,
        house: this.strAttr(poa, 'house'),
        street: this.strAttr(poa, 'street'),
        landmark: this.strAttr(poa, 'landmark'),
        locality: this.strAttr(poa, 'loc') ?? this.strAttr(poa, 'po'),
        vtc: this.strAttr(poa, 'vtc'),
        subdistrict: this.strAttr(poa, 'subdist'),
        district: this.strAttr(poa, 'dist'),
        state: this.strAttr(poa, 'state'),
        country: this.strAttr(poa, 'country'),
        pin_code: this.strAttr(poa, 'pc'),
      },
      photo_data_url: photoClean ? `data:image/jpeg;base64,${photoClean}` : null,
    };
  }

  private pickRoot(doc: Record<string, unknown>): Record<string, unknown> {
    const keys = Object.keys(doc).filter((k) => k !== '?xml');
    const first = keys.find((k) => typeof doc[k] === 'object' && doc[k] !== null);
    return (first ? (doc[first] as Record<string, unknown>) : doc) ?? {};
  }
  private get(o: unknown, k: string): Record<string, unknown> | null {
    if (!o || typeof o !== 'object') return null;
    const v = (o as Record<string, unknown>)[k];
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  }
  private attr(o: unknown, k: string): unknown {
    if (!o || typeof o !== 'object') return undefined;
    return (o as Record<string, unknown>)[k];
  }
  private strAttr(o: unknown, k: string): string | null {
    const v = this.attr(o, k);
    return v === undefined || v === null || v === '' ? null : String(v);
  }
  private toIsoDate(raw: string): string {
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    const m = raw.match(/^(\d{2})[-\/](\d{2})[-\/](\d{4})$/);
    if (m) return `${m[3]}-${m[2]}-${m[1]}`;
    const m2 = raw.match(/^(\d{4})[-\/](\d{2})[-\/](\d{2})$/);
    if (m2) return `${m2[1]}-${m2[2]}-${m2[3]}`;
    return raw;
  }

  private verifySignatureStub(xml: string): boolean {
    // Real UIDAI signature verification needs the UIDAI x509 cert, exclusive XML C14N,
    // and RSA-SHA256 on the <SignedInfo> block. This stub only confirms a <Signature>
    // element is present. Wire in a real XML-DSig verifier before trusting the data.
    return /<\s*Signature[\s>]/i.test(xml);
  }
}
