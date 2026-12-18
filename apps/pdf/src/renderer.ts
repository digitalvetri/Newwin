import { chromium, type Browser } from 'playwright-core';

export type PageSize = 'A4' | 'A5' | 'Letter';

export interface RenderRequest {
  html: string;
}

/** A request the page tried to make. Every one is refused; the list is returned for the log. */
export interface Blocked {
  url: string;
}

export interface RendererOptions {
  /** Most PDFs made at the same time; later requests wait. */
  concurrency: number;
  timeoutMs: number;
}

/**
 * One Chromium for the life of the process. Each PDF gets a fresh context with JavaScript off,
 * offline mode on and a route that aborts every request, so a template can never reach the
 * internet even if the network allowed it (§34.3: the data network has no internet either).
 */
export class Renderer {
  private browser: Browser | null = null;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly opts: RendererOptions) {}

  async start(): Promise<void> {
    // The container runs as an unprivileged user without user namespaces, so Chromium's own
    // sandbox cannot start; the container is the boundary, and JavaScript is off in every page.
    this.browser = await chromium.launch({ chromiumSandbox: false, args: ['--disable-dev-shm-usage', '--font-render-hinting=none'] });
  }

  get ready(): boolean {
    return this.browser?.isConnected() ?? false;
  }

  async stop(): Promise<void> {
    await this.browser?.close();
    this.browser = null;
  }

  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.opts.concurrency) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  async pdf(req: RenderRequest): Promise<{ pdf: Buffer; blocked: Blocked[] }> {
    if (!this.browser) throw new Error('renderer not started');
    const browser = this.browser;
    return this.slot(async () => {
      const context = await browser.newContext({ javaScriptEnabled: false, offline: true, serviceWorkers: 'block' });
      const blocked: Blocked[] = [];
      try {
        await context.route('**/*', (route) => {
          blocked.push({ url: route.request().url().slice(0, 200) });
          return route.abort('blockedbyclient');
        });
        const page = await context.newPage();
        page.setDefaultTimeout(this.opts.timeoutMs);
        await page.setContent(req.html, { waitUntil: 'load', timeout: this.opts.timeoutMs });
        const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true });
        return { pdf, blocked };
      } finally {
        await context.close();
      }
    });
  }
}
