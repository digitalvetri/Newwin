import { useSearchParams } from 'react-router';
import { loadOpenBranches } from '../pages/organization';
import { Select, useLoad } from './ui';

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
    <div className="w-full sm:w-56">
      <Select aria-label="Branch" value={params.get('branch_id') ?? ''} onChange={(e) => choose(e.target.value)}>
        <option value="">All branches</option>
        {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </Select>
    </div>
  );
}
