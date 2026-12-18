import { describe, expect, it } from 'vitest';
import { assertNoMocksInProduction, DisabledMessaging, MockMessaging } from '../src/index.js';

describe('assertNoMocksInProduction', () => {
  it('refuses any mock provider in production', () => {
    expect(() => assertNoMocksInProduction('production', { pan: 'off', messaging: 'mock' })).toThrow(/mock providers: messaging/);
  });
  it('allows mocks outside production', () => {
    expect(() => assertNoMocksInProduction('staging', { messaging: 'mock' })).not.toThrow();
  });
  it('allows production when everything is off', () => {
    expect(() => assertNoMocksInProduction('production', { pan: 'off', messaging: 'off' })).not.toThrow();
  });
});

describe('messaging', () => {
  it('mock is labelled and records messages', async () => {
    const m = new MockMessaging();
    expect(m.isMock).toBe(true);
    await m.send({ to: 'x', channel: 'sms', templateCode: 't', body: 'b' });
    expect(m.outbox()).toHaveLength(1);
  });
  it('disabled messaging fails loudly', async () => {
    await expect(new DisabledMessaging().send()).rejects.toThrow(/switched off/);
  });
});
