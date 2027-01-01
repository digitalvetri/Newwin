import { Link, useLocation } from 'react-router';
import { EmptyState, PageHeader } from '../components/ui';

export function NotFoundPage() {
  const { pathname } = useLocation();
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState title={`Nothing at ${pathname}`} action={<Link className="text-primary underline" to="/">Go to the first page</Link>}>
        The page may have moved, or you may not have access to it.
      </EmptyState>
    </>
  );
}
