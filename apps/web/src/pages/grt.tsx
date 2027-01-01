import { counted, type Stage } from '@newwin/contracts';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, type ApiError, type List } from '../api';
import { StoredPhoto } from '../components/aadhaar-card';
import { whereAmI } from '../components/check-in-bar';
import { PinHouse } from '../components/customer-parts';
import { LocalMap } from '../components/local-map';
import { toApiError } from '../components/loan-ui';
import { Mobile } from '../components/mobile';
import { PhotoField } from '../components/photo-field';
import { Button, Card, cx, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, fmtDate, FormError, Input, PageHeader, Select, sentence, Skeleton, StatusBadge, useLoad, useSubmit } from '../components/ui';
import { useSession } from '../session';
import { Directions, Facts, StageBadge } from './sales';

interface Row { id: string; group_code: string; name: string; center_name: string; grt_on: string; grt_time: string | null; goes_name: string | null; members: number }
const WHEN = { today: 'Today', coming: 'Coming', done: 'Done' } as const;
type When = keyof typeof WHEN;
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' });

export function GrtPage() {
  const [params, setParams] = useSearchParams();
  const asked = params.get('when') ?? 'today';
  const when: When = asked in WHEN ? (asked as When) : 'today';
  const list = useLoad(() => api<List<Row>>('GET', `/grt?when=${when}&limit=100`), [when]);
  return (
    <>
      <PageHeader title="GRT" crumbs={['GRT']} />
      <div role="tablist" aria-label="GRT" className="mb-4 flex gap-1 border-b border-line">
        {(Object.entries(WHEN) as [When, string][]).map(([k, t]) => <button key={k} type="button" role="tab" aria-selected={when === k} className={cx('-mb-px min-h-11 border-b-2 px-4 text-sm', when === k ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted hover:text-ink')} onClick={() => setParams({ when: k }, { replace: true })}>{t}</button>)}
      </div>
      {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data ? <Skeleton /> : (
        <DataTable
          rows={list.data.data} rowKey={(g) => g.id}
          empty={<EmptyState title={when === 'today' ? 'No GRT today' : when === 'coming' ? 'No GRT planned' : 'No GRT done yet'}>{when === 'done' ? 'A group shows here after "GRT done".' : 'A group comes here by itself when "CGT done" is pressed.'}</EmptyState>}
          columns={[
            { key: 'g', label: 'Group', render: (g) => <Link className="font-medium text-primary underline" to={`/grt/${g.id}`}>{g.name}<span className="block text-xs font-normal text-muted">{g.group_code}</span></Link> },
            { key: 'c', label: 'Center', render: (g) => g.center_name },
            { key: 'd', label: 'GRT date', render: (g) => `${day(g.grt_on)}, ${fmtDate(g.grt_on)}${g.grt_time ? `, ${g.grt_time.slice(0, 5)}` : ''}` },
            { key: 'w', label: 'Goes there', render: (g) => g.goes_name ?? '—' },
            { key: 'm', label: 'Members', align: 'right', render: (g) => g.members },
          ]}
        />
      )}
    </>
  );
}

interface GMember { customer_id: string; customer_code: string; full_name: string; primary_mobile: string; photo_file_id: string | null; latitude: string | null; longitude: string | null; accuracy_m: string | null; pinned_at: string | null; no_pin_reason: string | null; came: boolean; is_leader: boolean; location_agreed: boolean }
interface Grt {
  id: string; group_code: string; name: string; stage: Stage; application_id: string | null; branch_name: string; center_name: string; center_latitude: string | null; center_longitude: string | null; center_address: string | null;
  cgt_on: string; cgt_name: string; grt_on: string; grt_time: string | null; grt_by: string | null; goes_name: string | null; grt_notes: string | null; grt_photo_file_id: string | null; photo_file_id: string | null; grt_done_at: string | null; grt_done_by_name: string | null; before_grt: boolean;
  meets_at: 'leader' | 'member' | 'other'; meets_customer_id: string | null; meets_words: string | null; meets_no_pin_reason: string | null;
  members: GMember[]; dates: { old_on: string; new_on: string; reason: string; changed_by: string }[]; meeting: { place: string | null; latitude: string | null; longitude: string | null; accuracy_m: string | null; no_pin_reason: string | null }; needs: { field: string; message: string; member_id?: string }[];
}

export function GrtGroupPage() {
  const { id = '' } = useParams();
  const { can } = useSession();
  const g = useLoad(() => api<{ data: Grt }>('GET', `/grt/${id}`).then((r) => r.data), [id]);
  const people = useLoad(() => api<List<{ id: string; full_name: string }>>('GET', '/agents?status=active&limit=200').then((r) => r.data));
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [dating, setDating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  // The tick stays where the finger put it while it is being saved.
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [notes, setNotes] = useState<string | null>(null);
  if (g.error) return <ErrorState error={g.error} onRetry={g.reload} />;
  if (!g.data) return <Skeleton />;
  const d = g.data;
  const over = d.grt_done_at !== null;
  const write = can('grt.write') && !over;
  const save = async (body: object) => {
    setError(null);
    try { await api('PUT', `/grt/${id}`, body); await g.reload(); return true; } catch (e) { setError(toApiError(e)); await g.reload(); return false; }
  };
  const done = async () => {
    setTried(true);
    if (d.needs.length) return;
    setBusy(true);
    setError(null);
    try { await api('POST', `/grt/${id}/done`); await g.reload(); window.scrollTo({ top: 0 }); } catch (e) { setError(toApiError(e)); await g.reload(); } finally { setBusy(false); }
  };
  const fe = fieldErrors(error);
  const need = (field: string, who?: string) => tried && d.needs.find((n) => n.field === field && (!who || n.member_id === who))?.message;
  return (
    <>
      <PageHeader title={d.name} crumbs={['GRT', d.group_code]} actions={<Link to={`/sales/groups/${d.id}`}><Button>Open the group</Button></Link>}>
        <span className="flex flex-wrap items-center gap-2"><StageBadge stage={d.stage} /><span>{over ? `GRT done by ${d.grt_done_by_name}. It is in Loan Approval now.` : `GRT, ${day(d.grt_on)}, ${fmtDate(d.grt_on)}${d.grt_time ? `, ${d.grt_time.slice(0, 5)}` : ''}`}</span></span>
      </PageHeader>
      <div className="mb-4 empty:hidden"><FormError error={error} /></div>
      <Card className="mb-4">
        <Facts rows={[
          ['Center', <span key="c">{d.center_name} {d.center_latitude ? <Directions lat={d.center_latitude} lng={d.center_longitude!} /> : <span className="font-normal text-muted">not pinned</span>}</span>],
          ['CGT', `${fmtDate(d.cgt_on)}, ${d.cgt_name}`],
          ['Goes there', write && people.data ? <Select key="w" aria-label="Goes there" value={d.grt_by ?? ''} onChange={(e) => void save({ goes: e.target.value })}>{!d.grt_by && <option value="">Choose</option>}{[...people.data, ...(d.grt_by && !people.data.some((p) => p.id === d.grt_by) ? [{ id: d.grt_by, full_name: d.goes_name ?? '' }] : [])].map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</Select> : d.goes_name ?? '—'],
        ]} />
        {d.dates.length > 0 && <ul className="mt-3 border-t border-line pt-3 text-sm">{d.dates.map((x, i) => <li key={i}>Moved from {fmtDate(x.old_on)} to {fmtDate(x.new_on)}: {x.reason} <span className="text-muted">({x.changed_by})</span></li>)}</ul>}
      </Card>

      <Card className="mb-4">
        <h2 className="mb-3">Members, {d.members.filter((m) => m.came).length} of {d.members.length} came</h2>
        <ul className="grid gap-3">
          {d.members.map((m) => (
            <li key={m.customer_id} aria-label={m.full_name} className="rounded-card border border-line p-3">
              <div className="grid gap-3 sm:grid-cols-[auto_1fr_auto] sm:items-center">
                <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-6 accent-primary" aria-label={`${m.full_name} came`} checked={ticks[m.customer_id] ?? m.came} disabled={!write} onChange={(e) => { const came = e.target.checked; setTicks((x) => ({ ...x, [m.customer_id]: came })); void save({ members: [{ customer_id: m.customer_id, came }] }).then(() => setTicks(({ [m.customer_id]: _, ...x }) => x)); }} />
                  {m.photo_file_id ? <StoredPhoto fileId={m.photo_file_id} purpose="GRT" alt="" className="size-12 rounded-full object-cover" /> : <span aria-hidden className="size-12 rounded-full bg-primary-soft" />}
                  <span className="sm:hidden"><Name m={m} /></span></label>
                <div className="min-w-0"><span className="hidden sm:block"><Name m={m} /></span><Mobile n={m.primary_mobile} /></div>
                <div className="flex flex-wrap items-center gap-2">
                  {m.latitude ? <><StatusBadge status="House pinned" tone="green" /><Directions lat={m.latitude} lng={m.longitude!} /></> : m.no_pin_reason ? <StatusBadge status="Not pinned" tone="amber" /> : null}
                  {write && <Button aria-expanded={open === m.customer_id} onClick={() => setOpen(open === m.customer_id ? null : m.customer_id)}>{m.latitude ? 'Check again' : 'Pin this house'}</Button>}
                </div>
              </div>
              {m.no_pin_reason && !m.latitude && open !== m.customer_id && <p className="mt-2 text-sm">Not pinned: {m.no_pin_reason}</p>}
              {[need('came', m.customer_id), need('house', m.customer_id)].filter(Boolean).map((t) => <p key={String(t)} role="alert" className="mt-1 text-sm text-danger">{t}</p>)}
              {open === m.customer_id && write && (
                <div className="mt-3 border-t border-line pt-3">
                  <PinHouse path={`/grt/${id}/house/${m.customer_id}`} saved={m.latitude ? { latitude: m.latitude, longitude: m.longitude!, accuracy_m: m.accuracy_m, pinned_at: m.pinned_at! } : null} consent={m.location_agreed} may onChanged={g.reload} />
                  {!m.latitude && <Why label={`Why is the house of ${m.full_name} not pinned?`} was={m.no_pin_reason} error={fe['members.0.no_pin_reason']} onSave={async (no_pin_reason) => { const ok = await save({ members: [{ customer_id: m.customer_id, no_pin_reason }] }); if (ok && no_pin_reason) setOpen(null); return ok; }} />}
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <Meeting d={d} write={write} save={save} error={need('meets') || undefined} wrong={fe['meets.words']} />

      <Card className="mb-4">
        <div className="grid gap-6 md:grid-cols-2">
          <div><PhotoField title="Group photo, all members together" purpose="GRT" fileId={d.photo_file_id} note="Not taken yet. It is needed to finish the GRT." onSaved={write ? (group_photo_file_id) => save({ group_photo_file_id }) : undefined} />{need('photo') && <p role="alert" className="mt-1 text-sm text-danger">{need('photo')}</p>}</div>
          <PhotoField title="Photo of the training" purpose="GRT" fileId={d.grt_photo_file_id} onSaved={write ? (photo_file_id) => save({ photo_file_id }) : undefined} />
        </div>
        <div className="mt-5"><Field label="Notes" error={fe.notes}><textarea rows={3} disabled={!write} className="w-full rounded-[var(--radius-control)] border border-line bg-surface p-3 text-base" value={notes ?? d.grt_notes ?? ''} onChange={(e) => setNotes(e.target.value)} onBlur={() => { if (notes !== null && notes !== (d.grt_notes ?? '')) void save({ notes: notes || null }); }} /></Field></div>
      </Card>

      {!over && (
        <Card>
          {tried && d.needs.length > 0 && <div role="alert" className="mb-3 text-sm"><p className="font-semibold text-danger">Needed before GRT done</p><ul className="list-disc pl-5">{d.needs.map((n, i) => <li key={i}>{sentence(n.message)}</li>)}</ul></div>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!tried && d.needs.length > 0 && <p className="mr-auto text-sm text-muted">{counted(d.needs.length, 'thing')} still needed</p>}
            {write && <Button onClick={() => setDating(true)}>New date</Button>}
            {can('grt.done') ? <Button variant="primary" busy={busy} onClick={() => void done()}>GRT done</Button> : <p className="text-sm text-muted">A person who may finish a GRT presses "GRT done".</p>}
          </div>
        </Card>
      )}
      {over && d.application_id && can('approval.read') && <Link to={`/approval/${d.application_id}`}><Button variant="primary">Open in Loan Approval</Button></Link>}
      {dating && <NewDate g={d} onClose={() => setDating(false)} onSaved={() => { setDating(false); void g.reload(); }} />}
    </>
  );
}
const Name = ({ m }: { m: GMember }) => <><span className="font-medium [overflow-wrap:anywhere]">{m.full_name}</span> <span className="text-sm text-muted">{m.customer_code}{m.is_leader ? ', group leader' : ''}</span></>;

function Why({ label, was, error, onSave }: { label: string; error?: string; was: string | null; onSave: (reason: string | null) => Promise<boolean> }) {
  const [text, setText] = useState(was ?? '');
  const [busy, setBusy] = useState(false);
  return (
    <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
      <Field label={label} error={error} hint="Only when the phone finds no place, or they do not agree"><Input value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <Button busy={busy} disabled={text.trim() === (was ?? '')} onClick={() => { setBusy(true); void onSave(text.trim() || null).finally(() => setBusy(false)); }}>Save the reason</Button>
    </div>
  );
}

/** "Leader's house" is chosen already and uses that pin (C-23). */
function Meeting({ d, write, save, error, wrong }: { d: Grt; write: boolean; save: (b: object) => Promise<boolean>; error?: string; wrong?: string }) {
  const [at, setAt] = useState<{ latitude: number; longitude: number; accuracy_m: number | null; moved_by_hand: boolean } | null>(null);
  const [words, setWords] = useState(d.meets_words ?? '');
  const [say, setSay] = useState('');
  const [looking, setLooking] = useState(false);
  const other = d.meets_at === 'other';
  const now = d.meets_at === 'member' ? d.meets_customer_id ?? '' : d.meets_at;
  const body = (more: object = {}) => ({ meets: { at: 'other', words: words.trim() || null, ...more } });
  const find = async () => {
    setLooking(true);
    setSay('');
    const p = await whereAmI(20_000);
    setLooking(false);
    if (!p) return setSay('The phone did not give its place. Allow location for this app, go outside, and try again.');
    setAt({ latitude: p.latitude, longitude: p.longitude, accuracy_m: p.accuracy_m, moved_by_hand: false });
  };
  const show = at ?? (d.meeting.latitude ? { latitude: Number(d.meeting.latitude), longitude: Number(d.meeting.longitude), accuracy_m: null } : null);
  return (
    <Card className="mb-4">
      <h2 className="mb-3">Meeting place</h2>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="The group meets in" error={error}>
          <Select value={now} disabled={!write} onChange={(e) => void save({ meets: e.target.value === 'leader' ? { at: 'leader' } : e.target.value === 'other' ? { at: 'other' } : { at: 'member', customer_id: e.target.value } })}>
            <option value="leader">Leader's house</option>{d.members.filter((m) => !m.is_leader).map((m) => <option key={m.customer_id} value={m.customer_id}>House of {m.full_name}</option>)}<option value="other">Other place</option>
          </Select>
        </Field>
        {other && <Field label="What place is it?" required error={wrong}><Input disabled={!write} value={words} onChange={(e) => setWords(e.target.value)} onBlur={() => { if (words.trim() !== (d.meets_words ?? '')) void save(body()); }} /></Field>}
      </div>
      <div className="mt-3 space-y-3 text-sm">
        {show ? (
          <div className="max-w-xl"><LocalMap height={240} pins={[{ id: 'meet', latitude: show.latitude, longitude: show.longitude, fill: 'var(--color-ink)', shape: 'square', label: 'The meeting place' }]} onMove={write && other ? (latitude, longitude) => setAt({ latitude, longitude, accuracy_m: at?.accuracy_m ?? null, moved_by_hand: true }) : undefined} />
            {!at && <Directions lat={show.latitude} lng={show.longitude} />}</div>
        ) : <p className="text-muted">{other ? 'Not pinned yet. Stand there to pin it.' : d.meeting.no_pin_reason ? `Not pinned: ${d.meeting.no_pin_reason}` : 'It uses the pin of that house. Pin the house above.'}</p>}
        {say && <p role="alert" className="text-danger">{say}</p>}
        {write && other && (
          <div className="flex flex-wrap gap-2">
            {at && <Button variant="primary" onClick={() => void save(body({ pin: at })).then((ok) => { if (ok) setAt(null); })}>Save this place</Button>}
            <Button busy={looking} onClick={() => void find()}>{show ? 'Pin it again' : 'Pin this place'}</Button>
            {at && <Button onClick={() => setAt(null)}>Cancel</Button>}
          </div>
        )}
        {write && other && !show && <Why label="Why is the meeting place not pinned?" was={d.meets_no_pin_reason} onSave={(no_pin_reason) => save(body({ no_pin_reason }))} />}
      </div>
    </Card>
  );
}

function NewDate({ g, onClose, onSaved }: { g: Grt; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ date: g.grt_on, time: g.grt_time?.slice(0, 5) ?? '', reason: '' });
  const s = useSubmit(() => api('POST', `/grt/${g.id}/date`, { ...f, time: f.time || null }), onSaved);
  const fe = fieldErrors(s.error);
  return (
    <Dialog title="New date for the GRT" onClose={onClose}>
      <form onSubmit={s.submit} className="grid gap-4" noValidate>
        <FormError error={s.error} />
        <Field label="GRT date" required error={fe.date}><Input type="date" min={g.cgt_on} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Time" error={fe.time}><Input type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
        <Field label="Why?" required error={fe.reason}><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        <div className="flex gap-2"><Button variant="primary" type="submit" busy={s.busy}>Save</Button><Button onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}
