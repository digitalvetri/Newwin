import { NestFactory, DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import express from 'express';
import { MAX_UPLOAD_BYTES } from '@newwin/contracts';
import helmet from 'helmet';
import type { AppRequest } from './common/access';
import { requestContext } from './common/request-context.middleware';
import { routeCatalog, type RouteInfo } from './common/route-catalog';
import type { AppConfig } from './config/config';
import { runStartupChecks } from './config/startup-checks';
import { createDatabase, type Database } from './db/database';
import { AppModule } from './app.module';
import { SettingsService } from './modules/settings/settings.service';

export interface BuiltApp {
  app: NestExpressApplication;
  db: Database;
  routes: RouteInfo[];
}

/** Builds the application and runs every start-up check. Used by main.ts and by the tests. */
export async function buildApp(config: AppConfig, givenDb?: Database): Promise<BuiltApp> {
  const db = givenDb ?? createDatabase(config.database);
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config, db), { logger: ['error', 'warn'], bodyParser: false });
  // Coolify's proxy and ours stand in front, or the tunnel and ours: every address inside the server is
  // skipped, and the first one outside is the visitor. Counting one proxy gave everybody the same address (decision 0031).
  app.set('trust proxy', config.trustProxy ? 'loopback, linklocal, uniquelocal' : false);
  app.disable('x-powered-by');
  app.use(requestContext as unknown as (req: AppRequest, res: unknown, next: () => void) => void);
  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      hsts: { maxAge: 31536000, includeSubDomains: true },
    }),
  );
  // File bytes (PUT /files/upload/{token}) arrive raw, whatever the Content-Type; mounted before the
  // JSON parser so a mislabelled upload is never parsed as JSON.
  app.use('/api/v1/files/upload', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }));
  // Walk-in Aadhaar uploads (decision 0011): PUT /walk-ins/{id}/aadhaar takes the raw file too.
  app.use(/^\/api\/v1\/(walk-ins\/(read-aadhaar|[^/]+\/aadhaar)|(walk-ins|customers)\/[^/]+\/bank-statement)$/, express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }));
  app.useBodyParser('json', { limit: '100kb', strict: true });
  app.use(cookieParser());
  app.setGlobalPrefix('api/v1');

  const routes = routeCatalog(app.get(DiscoveryService), app.get(MetadataScanner), app.get(Reflector));
  try {
    await runStartupChecks(config, db, routes, () => app.get(SettingsService).unconfirmedStartupKeys());
    await app.init();
  } catch (err) {
    // Release the connections before reporting the refusal; the caller decides how to exit.
    await app.close();
    if (!givenDb) await db.destroy();
    throw err;
  }
  return { app, db, routes };
}
