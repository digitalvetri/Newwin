import 'reflect-metadata';
import { log } from './common/logger';
import { loadConfig } from './config/config';
import { buildApp } from './app.factory';

async function main(): Promise<void> {
  const config = loadConfig();
  const { app, db } = await buildApp(config);
  await app.listen(config.port, '0.0.0.0');
  log.info('api listening', { port: config.port, env: config.env, providers: config.providers });
  const shutdown = async (signal: string) => {
    log.info('shutting down', { signal });
    await app.close();
    await db.destroy();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  // Start-up refusals and configuration errors land here and stop the process.
  log.error('api failed to start', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
