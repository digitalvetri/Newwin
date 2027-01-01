import { useState } from 'react';
import { counted } from '@newwin/contracts';
import { api, type List } from '../api';
import { useSession } from '../session';
import { LocalMap } from './local-map';
import { whereAmI } from './check-in-bar';
import { Button, Dialog, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, Select, useLoad, useSubmit } from './ui';

export const WEEKDAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export interface Center {
  id: string; branch_id: string; branch_name: string; code: string; name: string; meeting_place: string | null; first_meeting_on: string | null; meeting_weekday: number | null; meeting_time: string | null; status: string;
  latitude: string | null; longitude: string | null; location_accuracy_m: string | null; location_address: string | null; location_at: string | null; location_by_name: string | null; executives: { id: string; full_name: string }[]; center_leader: { customer_id: string; full_name: string; mobile: string; gone: boolean } | null; members: number; groups: number; customers: number;
}
interface Pin { latitude: number; longitude: number; accuracy_m: number | null; address: string | null }

export const meets = (c: Pick<Center, 'meeting_weekday' | 'meeting_time'>) => (c.meeting_weekday ? `${WEEKDAYS[c.meeting_weekday]}${c.meeting_time ? ` ${c.meeting_time.slice(0, 5)}` : ''}` : 'No meeting day');
export const directions = (lat: number | string, lng: number | string) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

const plain = (name: string) => name.toLowerCase().replace(/^dummy\s+/, '').replace(/\b(street|st|road|rd|nagar|colony|center|centre)\b/g, '').replace(/[^\p{L}\p{M}\d]/gu, '');
/** Nearly the same name: one inside the other, or up to two letters different (C-20). */
export function alike(a: string, b: string): boolean {
  const x = plain(a), y = plain(b);
  if (x.length < 3 || y.length < 3) return x !== '' && x === y;
  if (x.includes(y) || y.includes(x)) return true;
  let row = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const now = [i];
    for (let j = 1; j <= y.length; j++) now[j] = Math.min(row[j]! + 1, now[j - 1]! + 1, row[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    row = now;
  }
  return row[y.length]! <= Math.min(2, Math.floor(Math.max(x.length, y.length) / 4));
}

/** New center or edit, over the page: nothing typed behind it is lost (C-09, C-18). */
export function CenterBox({ center, branch, onClose, onSaved }: { center?: Center; branch: { id: string; name: string }; onClose: () => void; onSaved: (id: string) => void }) {
  const { session } = useSession();
  const people = useLoad(() => api<List<{ id: string; full_name: string }>>('GET', '/agents?status=active&limit=200').then((r) => r.data));
  const own = session?.sees_all === false;
  const was = { name: center?.name ?? '', code: '', first_meeting_on: center?.first_meeting_on ?? '', meeting_time: center?.meeting_time?.slice(0, 5) ?? '', agent_id: center ? (center.executives.length === 1 ? center.executives[0]!.id : '') : own ? session!.user_id : '', address: center?.location_address ?? '' };
  const [f, setF] = useState(was);
  const old: Pin | null = center?.latitude && center.longitude ? { latitude: Number(center.latitude), longitude: Number(center.longitude), accuracy_m: center.location_accuracy_m === null ? null : Number(center.location_accuracy_m), address: center.location_address } : null;
  const [pin, setPin] = useState<Pin | null>(old);
  const [finding, setFinding] = useState(false);
  const [say, setSay] = useState('');
  const [closing, setClosing] = useState(false);
  const [map, setMap] = useState(false);
  const [other, setOther] = useState(false);
  const known = useLoad(() => loadCenters(branch.id));
  const twins = center || other ? [] : (known.data ?? []).filter((c) => c.status === 'active' && alike(c.name, f.name));
  const places = (known.data ?? []).filter((c) => c.latitude && c.id !== center?.id);
  const locate = async () => {
    setFinding(true);
    setSay('');
    const p = await whereAmI(20_000);
    setFinding(false);
    if (!p) return setSay('This phone did not give its place. Allow location for this app, go near a window and try again.');
    setPin({ ...p, address: f.address || null });
  };
  const s = useSubmit(async () => {
    const moved = pin !== old || f.address !== was.address;
    const more = { ...(moved ? { location: pin ? { ...pin, address: f.address.trim() || null } : null } : {}) };
    if (center) {
      const change = {
        ...(f.name !== was.name ? { name: f.name } : {}), ...(f.first_meeting_on !== was.first_meeting_on ? { first_meeting_on: f.first_meeting_on || null } : {}), ...(f.meeting_time !== was.meeting_time ? { meeting_time: f.meeting_time || null } : {}),
        ...(!own && f.agent_id && f.agent_id !== was.agent_id ? { agent_id: f.agent_id } : {}), ...more,
      };
      if (Object.keys(change).length) await api('PATCH', `/centers/${center.id}`, change);
      saved.id = center.id;
    } else {
      const r = await api<{ data: { id: string } }>('POST', '/centers', { branch_id: branch.id, name: f.name, ...(f.code.trim() ? { code: f.code.trim() } : {}), first_meeting_on: f.first_meeting_on || null, meeting_time: f.meeting_time || null, ...(f.agent_id && !own ? { agent_id: f.agent_id } : {}), ...more });
      saved.id = r.data.id;
    }
  }, () => onSaved(saved.id));
  const [saved] = useState({ id: '' });
  const turn = useSubmit(() => api('PATCH', `/centers/${center!.id}`, { status: center!.status === 'active' ? 'inactive' : 'active' }), () => onSaved(center!.id));
  const fe = fieldErrors(s.error);
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const day = f.first_meeting_on ? WEEKDAYS[new Date(`${f.first_meeting_on}T00:00:00Z`).getUTCDay() || 7] : center?.meeting_weekday ? WEEKDAYS[center.meeting_weekday] : null;
  return (
    <Dialog title={center ? `Edit ${center.name}` : `New center in ${branch.name}`} onClose={onClose}>
      {people.error ? <ErrorState error={people.error} onRetry={people.reload} /> : (
        <form onSubmit={s.submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          <div className="sm:col-span-2"><FormError error={s.error ?? turn.error} /></div>
          <Field label="Center name" required error={fe.name}><Input value={f.name} onChange={on('name')} /></Field>
          {center ? <Field label="Center ID"><Input value={center.code} disabled readOnly /></Field> : <Field label="Center ID" error={fe.code} hint="Leave empty: the app gives the next one"><Input value={f.code} className="uppercase" placeholder="CEN-…" onChange={on('code')} /></Field>}
          <Field label="Meeting date" error={fe.first_meeting_on} hint={day ? `Meets every ${day}` : 'The first meeting. Its weekday becomes the meeting day'}><Input type="date" value={f.first_meeting_on} onChange={on('first_meeting_on')} /></Field>
          <Field label="Meeting time" error={fe.meeting_time}><Input type="time" value={f.meeting_time} onChange={on('meeting_time')} /></Field>
          <div className="sm:col-span-2"><Field label="Field Executive" error={fe.agent_id} hint={own ? 'You' : center && center.executives.length > 1 ? `Now shared by ${center.executives.map((e) => e.full_name).join(', ')}. Choosing one gives it to that person` : 'Looks after this center and its customers'}><Select value={f.agent_id} disabled={own} onChange={on('agent_id')}><option value="">Choose</option>{people.data?.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</Select></Field></div>
          <fieldset className="rounded-card border border-line p-4 text-sm sm:col-span-2">
            <legend className="px-1 font-medium">Location</legend>
            {pin ? (
              <>
                <p className="tabular font-medium">{pin.latitude.toFixed(6)}, {pin.longitude.toFixed(6)}</p>
                <p className="text-muted">{pin.accuracy_m !== null && `Correct to about ${Math.round(pin.accuracy_m)} m. `}{pin === old && center?.location_at && `Pinned ${fmtDateTime(center.location_at)}${center.location_by_name ? ` by ${center.location_by_name}` : ''}`}</p>
                {pin.accuracy_m !== null && pin.accuracy_m > 50 && <p role="status" className="mt-1 font-medium text-warning">The phone may be off by {Math.round(pin.accuracy_m)} m. Stand in the open and try again.</p>}
              </>
            ) : <p className="text-muted">Location not pinned</p>}
            {say && <p role="alert" className="mt-1 text-danger">{say}</p>}
            <div className="my-2 flex flex-wrap gap-2">
              <Button busy={finding} onClick={() => void locate()}>{pin ? 'Try again here' : 'Pin this place'}</Button>
              {!map && <Button onClick={() => { setMap(true); if (!pin && places[0]) setPin({ latitude: Number(places[0].latitude), longitude: Number(places[0].longitude), accuracy_m: null, address: f.address || null }); }}>{pin ? 'Move the pin' : 'Choose on the map'}</Button>}
              {pin && <a href={directions(pin.latitude, pin.longitude)} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line px-5 font-semibold hover:border-primary hover:text-primary">Directions</a>}
            </div>
            {map && (
              <div className="mb-3 grid gap-2">
                {places.length > 0 && <Field label="Start near" hint="Places pinned before in this branch. Then drag the pin to the right spot"><Select value="" onChange={(e) => { const c = places.find((x) => x.id === e.target.value); if (c) setPin({ latitude: Number(c.latitude), longitude: Number(c.longitude), accuracy_m: null, address: f.address || null }); }}><option value="">Choose</option>{places.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>}
                {pin ? <LocalMap height={300} pins={[{ id: 'center', latitude: pin.latitude, longitude: pin.longitude, fill: 'var(--color-primary)', label: 'The center. Drag to correct, or use the arrow keys' }]} onMove={(latitude, longitude) => setPin({ ...pin, latitude, longitude, accuracy_m: null })} /> : <p className="text-muted">Nothing is pinned near here yet. Press "Pin this place" once at the center, then the pin can be moved here.</p>}
              </div>
            )}
            {pin && <Field label="Address of the place" error={fe['location.address']}><Input value={f.address} onChange={on('address')} /></Field>}
          </fieldset>
          {twins.length > 0 && (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-card border border-gold bg-gold/15 p-3 text-sm sm:col-span-2">
              <span className="mr-auto font-medium">Is it this one?</span>
              {twins.slice(0, 3).map((c) => <Button key={c.id} onClick={() => onSaved(c.id)}>{c.name}, {counted(c.groups, 'group')}</Button>)}
              <Button variant="ghost" onClick={() => setOther(true)}>No, a new one</Button>
            </div>
          )}
          {closing && <p className="text-sm sm:col-span-2">{center!.name} leaves the lists for new work. Its groups, customers and loans stay.</p>}
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button variant="primary" type="submit" busy={s.busy} disabled={twins.length > 0}>{center ? 'Save' : 'Add center'}</Button><Button onClick={onClose}>Cancel</Button>
            {center && (center.status !== 'active' ? <Button className="sm:ml-auto" busy={turn.busy} onClick={(e) => void turn.submit(e)}>Open again</Button> : closing ? <Button variant="danger" className="sm:ml-auto" busy={turn.busy} onClick={(e) => void turn.submit(e)}>Yes, close it</Button> : <Button variant="ghost" className="sm:ml-auto" onClick={() => setClosing(true)}>Close center</Button>)}
          </div>
        </form>
      )}
    </Dialog>
  );
}

export const loadCenters = (branchId?: string) => api<List<Center>>('GET', `/centers?limit=200${branchId ? `&branch_id=${branchId}` : ''}`).then((r) => r.data);

/** The center list of a branch; the last line makes a new one without leaving the page. */
export function CenterSelect({ branch, value, onChange, error, required, disabled }: { branch: { id: string; name: string } | null; value: string; onChange: (id: string, box?: HTMLSelectElement) => void; error?: string; required?: boolean; disabled?: boolean }) {
  const { can } = useSession();
  const centers = useLoad(() => (branch ? loadCenters(branch.id).then((r) => r.filter((c) => c.status === 'active')) : Promise.resolve([] as Center[])), [branch?.id]);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Field label="Center" required={required} error={error ?? centers.error?.message}>
        <Select value={value} disabled={!branch || disabled} onChange={(e) => (e.target.value === '+' ? setAdding(true) : onChange(e.target.value, e.target))}>
          <option value="">{branch ? 'Choose' : 'Choose the branch first'}</option>
          {centers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}, {counted(c.groups, 'group')}, {counted(c.members, 'member')}</option>)}
          {can('center.manage') && branch && <option value="+">+ New center</option>}
        </Select>
      </Field>
      {adding && branch && <CenterBox branch={branch} onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); void centers.reload().then(() => onChange(id)); }} />}
    </>
  );
}
