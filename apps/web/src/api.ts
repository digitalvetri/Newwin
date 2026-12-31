/** Thin client for /api/v1 (§27). Problem bodies (§27.1) become ApiError; nothing fails silently. */
export interface FieldError { field: string; message: string; member_id?: string }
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

export async function api<T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...extraHeaders };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  let res: Response;
  let text: string;
  try {
    res = await fetch(`/api/v1${path}`, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
    // The line can also drop in the middle of the answer.
    text = await res.text();
  } catch {
    throw new ApiError({ code: 'network', title: 'Cannot reach the server. Check the connection and try again.', status: 0 });
  }
  if (res.status === 204) return undefined as T;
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

/** Raw request for file bytes: same error handling as api(), but the body is binary. */
async function raw(method: 'GET' | 'PUT', url: string, body?: Blob): Promise<Response> {
  const headers: Record<string, string> = {};
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  if (body) headers['Content-Type'] = 'application/octet-stream';
  let res: Response;
  try {
    res = await fetch(url, { method, headers, credentials: 'same-origin', body, cache: 'no-store' });
  } catch {
    throw new ApiError({ code: 'network', title: 'Cannot reach the server. Check the connection and try again.', status: 0 });
  }
  if (!res.ok) {
    let p: Partial<Problem> = {};
    try {
      p = await res.json();
    } catch {
      /* keep the generic title below */
    }
    throw new ApiError({ code: p.code ?? 'error', title: p.title ?? `Request failed (${res.status})`, status: res.status, detail: p.detail, request_id: p.request_id, errors: p.errors });
  }
  return res;
}

/** PUT raw file bytes to an API path that takes them directly, and read the JSON answer. */
export function rawPut<T>(url: string, body: Blob, extraHeaders: Record<string, string> = {}): Promise<T> {
  return rawSend<T>('PUT', url, body, extraHeaders);
}

/** Sends a file as the raw request body (uploads and Aadhaar reading). */
export async function rawSend<T>(method: 'PUT' | 'POST', url: string, body: Blob, extraHeaders: Record<string, string> = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream', ...extraHeaders };
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
  let res: Response;
  try {
    res = await fetch(url, { method, headers, credentials: 'same-origin', body, cache: 'no-store' });
  } catch {
    throw new ApiError({ code: 'network', title: 'Cannot reach the server. Check the connection and try again.', status: 0 });
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    throw new ApiError({ code: 'bad_response', title: 'The server sent an answer this screen cannot read.', status: res.status });
  }
  if (!res.ok) {
    const p = (json ?? {}) as Partial<Problem>;
    throw new ApiError({ code: p.code ?? 'error', title: p.title ?? `Request failed (${res.status})`, status: res.status, detail: p.detail, request_id: p.request_id, errors: p.errors });
  }
  return json as T;
}

/** Two-step private upload (§27.11): a 5-minute link, then the bytes. Returns the file ID. */
export async function uploadFile(blob: Blob, fileName: string, classification: 'identity' | 'photo' | 'signed_document' | 'financial' | 'general'): Promise<string> {
  const link = await api<{ data: { file_id: string; upload_url: string } }>('POST', '/files/upload-url', { file_name: fileName, mime_type: blob.type || 'application/octet-stream', size_bytes: blob.size, classification });
  const res = await raw('PUT', link.data.upload_url, blob);
  const json = (await res.json()) as { data: { file_id: string } };
  return json.data.file_id;
}

/** Saves something that uses a fresh upload: waits for the virus check (it runs every 10 seconds), then gives up with the server's answer. */
export async function afterScan<T>(save: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await save();
    } catch (e) {
      if (!(e instanceof ApiError) || e.problem.code !== 'file_not_ready' || i >= 12) throw e;
      await new Promise((ok) => setTimeout(ok, 1500));
    }
  }
}

/** Opens a private file through a 60-second link; the caller revokes the object URL when done. */
export async function openFile(fileId: string, purpose: string): Promise<string> {
  const link = await api<{ data: { url: string } }>('POST', `/files/${fileId}/view-link`, { purpose });
  const res = await raw('GET', link.data.url);
  return URL.createObjectURL(await res.blob());
}

export async function openReceipt(receiptNo: string, duplicate: boolean): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      const link = await api<{ data: { url: string } }>('POST', `/receipts/${encodeURIComponent(receiptNo)}/print-link`, { duplicate });
      const res = await raw('GET', link.data.url);
      return URL.createObjectURL(await res.blob());
    } catch (e) {
      if (!(e instanceof ApiError) || e.problem.code !== 'document_not_ready' || i >= 8) throw e;
      await new Promise((ok) => setTimeout(ok, 1500));
    }
  }
}

/** Opens a finished export (§27.25 GET /jobs/{id} gives a short-lived link). Returns an object URL the caller revokes. */
export async function openDownload(url: string): Promise<string> {
  const res = await raw('GET', url);
  return URL.createObjectURL(await res.blob());
}

/** A random id for a request. `crypto.randomUUID` is missing when the page is opened over plain http. */
export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
