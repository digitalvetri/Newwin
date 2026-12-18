import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors';
import { log } from '../../common/logger';
import { CONFIG, type AppConfig } from '../../config/config';

/**
 * Talks to the pdf service (apps/pdf) on the internal data network. Any failure is logged and
 * returned as 502 render_failed; there is no fallback renderer (rule 8).
 */
@Injectable()
export class PdfClient {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  async render(html: string): Promise<Buffer> {
    let res: Response;
    try {
      res = await fetch(`${this.config.pdf.url}/render`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ html }),
        signal: AbortSignal.timeout(this.config.pdf.timeoutMs),
      });
    } catch (err) {
      log.error('pdf service unreachable', { error: (err as Error).message });
      throw new AppError(502, 'render_failed');
    }
    if (!res.ok || res.headers.get('content-type') !== 'application/pdf') {
      log.error('pdf service refused the render', { status: res.status, body: (await res.text()).slice(0, 200) });
      throw new AppError(502, 'render_failed');
    }
    const blocked = Number(res.headers.get('x-blocked-requests') ?? '0');
    if (blocked > 0) log.error('rendered page tried to load outside resources; all were refused', { blocked });
    return Buffer.from(await res.arrayBuffer());
  }
}
