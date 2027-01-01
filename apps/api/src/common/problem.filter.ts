import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { ERROR_TITLES, ERROR_TYPE_BASE, type ErrorCode, type ProblemBody } from '@newwin/contracts';
import type { Response } from 'express';
import type { AppRequest } from './access';
import { AuditService } from './audit.service';
import { AppError } from './errors';
import { log } from './logger';

/**
 * Renders every failure in the §27.1 error body. Unexpected errors become 500 internal_error
 * with no details in the response; the details go to the server log with the request ID, so a
 * user can quote the ID and nothing fails silently (rule 8).
 */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  constructor(private readonly audit: AuditService) {}

  /**
   * A7 rule 7: every attempt refused for who the person is goes to the audit log, on its own
   * connection because the request's transaction has rolled back. Asking for the password again and
   * a missing CSRF token are not refusals of the person.
   */
  private async refused(req: AppRequest, code: string, detail?: string): Promise<void> {
    const p = req.ctx?.principal;
    if (!p) return;
    try {
      await this.audit.write(req.ctx, { action: 'access.refused', entityType: 'route', entityId: `${req.method} ${req.route?.path ?? req.path}`, after: { code, role: p.baseRole, path: req.path, ...(detail ? { detail } : {}) } });
    } catch (err) {
      log.error('refused attempt could not be written to the audit log', { request_id: req.ctx.requestId, error: (err as Error).message });
    }
  }

  async catch(exception: unknown, host: ArgumentsHost): Promise<void> {
    const http = host.switchToHttp();
    const req = http.getRequest<AppRequest>();
    const res = http.getResponse<Response>();
    const requestId = req.ctx?.requestId ?? 'unknown';

    let status = 500;
    let code: ErrorCode = 'internal_error';
    let extra: Partial<ProblemBody> = {};
    let headers: Record<string, string> = {};

    if (exception instanceof AppError) {
      status = exception.status;
      code = exception.code;
      headers = exception.options.headers ?? {};
      if (exception.options.errors) extra.errors = exception.options.errors;
      if (exception.options.detail) extra.detail = exception.options.detail;
      if (exception.options.existingCustomerId) extra.existing_customer_id = exception.options.existingCustomerId;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      // Nest's own errors: unknown route, unreadable JSON, payload too large.
      code = status === 404 ? 'not_found' : status === 400 ? 'malformed_request' : status === 413 ? 'malformed_request' : 'internal_error';
      if (code === 'internal_error') status = 500;
      if (status === 413) extra.detail = 'The request is too large';
      else if (code === 'malformed_request') status = 400;
    } else if ((exception as { type?: string })?.type === 'entity.parse.failed') {
      status = 400;
      code = 'malformed_request';
    } else if ((exception as { type?: string })?.type === 'entity.too.large') {
      // Raised by the body parsers: the raw upload parser (10 MB) or the JSON parser (100 KB).
      status = 413;
      code = req.path.startsWith('/api/v1/files/upload/') || /^\/api\/v1\/walk-ins\/(read-aadhaar|[^/]+\/aadhaar)$|\/bank-statement$/.test(req.path) ? 'file_too_large' : 'malformed_request';
      extra.detail = code === 'file_too_large' ? 'Choose a smaller one' : 'The request is too large';
    }

    if (status >= 500) {
      const err = exception as Error;
      log.error('request failed', { request_id: requestId, method: req.method, path: req.path, error: err?.message, stack: err?.stack });
    }

    if (code === 'same_person' || (status === 403 && code !== 'reauth_required' && code !== 'csrf_failed')) await this.refused(req, code, extra.detail);

    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    const body: ProblemBody = { type: `${ERROR_TYPE_BASE}${code}`, title: ERROR_TITLES[code], status, code, request_id: requestId, ...extra };
    res.status(status).type('application/problem+json').json(body);
  }
}
