/** Thin client for /api/v1 (§27). Problem bodies (§27.1) become ApiError; nothing fails silently. */
export interface FieldError { field: string; message: string }
export interface Problem { code: string; title: string; status: number; detail?: string; request_id?: string; errors?: FieldError[] }

export class ApiError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.detail ?? problem.title);
  }
  get status() { return this.problem.status; }
}

let csrfToken: string | null = null;
export const setCsrf = (t: string | null) => { csrfToken = t; };

let onUnauthenticated: () => void = () => undefined;
export const setUnauthenticatedHandler = (fn: () => void) => { onUnauthenticated = fn; };

export async function api<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError({ code: 'network', title: 'Cannot reach the server. Check the connection and try again.', status: 0 });
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiError({ code: 'bad_response', title: 'The server sent an answer this screen cannot read.', status: res.status, request_id: res.headers.get('X-Request-Id') ?? undefined });
  }
  if (!res.ok) {
    const p = (json ?? {}) as Partial<Problem>;
    const problem: Problem = { code: p.code ?? 'error', title: p.title ?? `Request failed (${res.status})`, status: res.status, detail: p.detail, request_id: p.request_id ?? res.headers.get('X-Request-Id') ?? undefined, errors: p.errors };
    if (res.status === 401 && !path.startsWith('/auth/')) onUnauthenticated();
    throw new ApiError(problem);
  }
  return json as T;
}

export interface List<T> { data: T[]; meta: { next_cursor: string | null; total?: number } }
