import type { AppRequest } from './access';

/** A PDF's password comes in a header, never in the URL, and is never logged or stored. */
export function documentPassword(req: AppRequest): string | undefined {
  const raw = req.headers['x-document-password'];
  return typeof raw === 'string' && raw.length > 0 && raw.length <= 64 ? raw : undefined;
}
