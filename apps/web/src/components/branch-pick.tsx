import { useSearchParams } from 'react-router';
import { loadOpenBranches } from '../pages/organization';
import { Icon } from './icons';
import { useLoad } from './ui';

/** All branches, or one of them (C-12). The choice is in the address, so a link keeps it. */
export function BranchPick() {
  const [params, setParams] = useSearchParams();
  const branches = useLoad(loadOpenBranches);
  const choose = (id: string) => setParams((old) => {
    const p = new URLSearchParams(old);
    if (id) p.set('branch_id', id); else p.delete('branch_id');
    return p;
  }, { replace: true });
  return (
    <div className="relative w-full sm:w-52">
      <Icon name="building" className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-ink" />
      <select aria-label="Branch" value={params.get('branch_id') ?? ''} onChange={(e) => choose(e.target.value)} className="min-h-11 w-full appearance-none truncate rounded-full border border-line bg-surface pl-12 pr-11 text-base shadow-pill hover:border-primary/40 focus:border-primary focus:ring-2 focus:ring-primary/15 focus:outline-none md:text-sm">
        <option value="">All branches</option>
        {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
      <Icon name="down" className="pointer-events-none absolute right-4 top-1/2 size-4 -translate-y-1/2 text-ink" />
    </div>
  );
}
