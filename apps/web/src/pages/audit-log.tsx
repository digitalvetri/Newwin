import { useState } from 'react';
import { api, type List } from '../api';
import { auditAction, auditRecord } from '../audit-words';
import { Button, DataTable, EmptyState, ErrorState, fmtDateTime, PageHeader, Skeleton, useLoad } from '../components/ui';

interface AuditRow { id: string; actor: string | null; action: string; entity_type: string; entity_id: string; reason: string | null; request_id: string | null; occurred_at: string }

export function AuditLogPage() {
  const [cursor, setCursor] = useState<string | null>(null);
  const page = useLoad(() => api<List<AuditRow>>('GET', `/audit-logs?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), [cursor]);
  return (
    <>
      <PageHeader title="Audit log" crumbs={['Settings']}>Every change, newest first. Rows cannot be edited or deleted.</PageHeader>
      {page.loading ? <Skeleton /> : page.error ? <ErrorState error={page.error} onRetry={page.reload} /> : (
        <>
          <DataTable
            rows={page.data?.data ?? []}
            rowKey={(r) => r.id}
            empty={<EmptyState title="No audit entries yet" />}
            columns={[
              { key: 'when', label: 'When', render: (r) => fmtDateTime(r.occurred_at) },
              { key: 'who', label: 'Who', render: (r) => r.actor ?? 'System' },
              { key: 'action', label: 'Action', render: (r) => auditAction(r.action) },
              { key: 'what', label: 'Record', render: (r) => <>{auditRecord(r.entity_type)} {/^[0-9a-f]{8}-/.test(r.entity_id) && <span className="font-mono text-xs text-muted">{r.entity_id.slice(0, 8)}</span>}</> },
              { key: 'reason', label: 'Reason', render: (r) => r.reason?.replace(/ \(Q-\d+\)/g, '') ?? '—' },
            ]}
          />
          <div className="mt-4 flex gap-2">
            {cursor && <Button onClick={() => setCursor(null)}>Newest</Button>}
            {page.data?.meta.next_cursor && <Button onClick={() => setCursor(page.data!.meta.next_cursor)}>Older</Button>}
          </div>
        </>
      )}
    </>
  );
}
