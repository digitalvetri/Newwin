/**
 * CLAUDE.md rule 6: mocks cannot run in production. Called at start-up by the API and the worker,
 * before anything listens or runs.
 */
export function assertNoMocksInProduction(env: string, providers: Record<string, string>): void {
  if (env !== 'production') return;
  const mocks = Object.entries(providers).filter(([, mode]) => mode === 'mock').map(([name]) => name);
  if (mocks.length) {
    throw new Error(`Refusing to start in production with mock providers: ${mocks.join(', ')}. Set them to a real adapter or "off".`);
  }
}
