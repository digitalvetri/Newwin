import { useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../api';
import { useSession } from '../session';
import { Button, cx, fmtDateTime, FormError, Select, StatusBadge } from './ui';

export interface CreditReport { id: string; bureau: string; is_mock: boolean; pulled_at: string; expires_at: string; restricted: boolean; score?: number | null; score_note?: string | null; active_loan_count?: number | null }
export interface CreditOverview { available: boolean; consent: boolean; report: CreditReport | null }
interface PullResult { outcome: string; error_code: string | null; provider_message: string | null; report: CreditReport | null }

const tone = (score: number | null | undefined) => (typeof score !== 'number' ? 'border-line text-muted' : score >= 750 ? 'border-success text-success' : score >= 650 ? 'border-warning text-warning' : 'border-danger text-danger');

/**
 * Credit score for a walk-in or a customer (decision 0022). The consent box is never ticked for the
 * person. An admin sees the score; a field agent sees only that the check was done.
 */
export function CreditScore({ path, credit, hasPan, noticeVersion, onDone }: { path: string; credit: CreditOverview; hasPan: boolean; noticeVersion: string | undefined; onDone: () => Promise<void> | void }) {
  const { can } = useSession();
  const [agreed, setAgreed] = useState(false);
  const [language, setLanguage] = useState<'ta' | 'en'>('ta');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const r = credit.report;
  const pull = async () => {
    setBusy(true);
    setError(null);
    setRefused(null);
    try {
      const res = await api<{ data: PullResult }>('POST', path, credit.consent ? {} : { consent: { notice_version: noticeVersion, language } });
      if (res.data.outcome === 'error') setRefused(res.data.provider_message ?? res.data.error_code ?? 'The provider gave no reason.');
      await onDone();
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      {r ? (
        <div className="flex items-center gap-4">
          {!r.restricted && (
            <div className={cx('flex size-20 shrink-0 flex-col items-center justify-center rounded-full border-4', tone(r.score))}>
              <span className="text-xl font-bold tabular">{r.score ?? '—'}</span>
              <span className="text-[10px] uppercase text-muted">score</span>
            </div>
          )}
          <div className="text-sm">
            <p className="font-medium">{r.restricted ? 'Credit score pulled. An admin can see it.' : `${r.bureau.toUpperCase()} credit score`} {r.is_mock && <StatusBadge status="Not checked (MOCK)" tone="red" />}</p>
            {!r.restricted && r.score_note && <p>{r.score_note}</p>}
            {!r.restricted && <p>Active loans elsewhere: {r.active_loan_count ?? 'not reported'}</p>}
            <p className="text-muted">Pulled {fmtDateTime(r.pulled_at)}, valid until {fmtDateTime(r.expires_at)}</p>
          </div>
        </div>
      ) : <p className="text-sm text-muted">Credit score: not pulled.</p>}
      <FormError error={error} />
      {refused && <p role="alert" className="rounded-card border border-danger/40 bg-danger/10 p-3 text-sm">The credit score could not be pulled: {refused}</p>}
      {!credit.available ? (
        <p className="text-sm text-muted">The credit score provider is switched off. {can('settings.manage') ? <Link className="text-primary underline" to="/settings/integrations">Set it up in Settings → Integrations</Link> : 'An admin can switch it on.'}</p>
      ) : can('verification.initiate') && (
        <>
          {!credit.consent && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> The person agreed to a credit check (notice {noticeVersion ?? 'not set'})</label>
              <Select aria-label="Credit notice language" className="w-auto" value={language} onChange={(e) => setLanguage(e.target.value as 'ta' | 'en')}><option value="ta">Read in Tamil</option><option value="en">Read in English</option></Select>
            </div>
          )}
          <Button type="button" busy={busy} disabled={!hasPan || (!credit.consent && !agreed)} onClick={() => void pull()}>{r ? 'Pull again' : 'Pull credit score'}</Button>
          <p className="text-xs text-muted">{hasPan ? 'Each pull is charged by the provider.' : 'Save the PAN first.'}</p>
        </>
      )}
    </div>
  );
}
