import { randomUUID } from 'node:crypto';
import type { NextFunction, Response } from 'express';
import type { AppRequest } from './access';

/** Gives every request an ID, returned as X-Request-Id and written to logs and audit rows (§27.1). */
export function requestContext(req: AppRequest, res: Response, next: NextFunction): void {
  const requestId = randomUUID();
  req.ctx = { requestId, ip: req.ip ?? null };
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('Cache-Control', 'no-store');
  next();
}
