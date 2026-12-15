// The NOTAM relay for Runup for Windows (worker/relay.ts), through the real Worker.
import { describe, expect, it } from 'vitest';
import worker from '../../worker/index';
import { fakeD1 } from './backend';

const testEnv = (over: Record<string, unknown> = {}) => ({ DB: fakeD1({ desktop: false }), ...over });
const get = (env: ReturnType<typeof testEnv>, path: string, headers: Record<string, string> = {}) =>
  worker.fetch(new Request(`https://runup.example.workers.dev${path}`, { headers: { 'CF-Connecting-IP': '1.2.3.4', ...headers } }), env);

describe('NOTAM relay', () => {
  it('stays closed without the relay key until RELAY_OPEN is "yes"', async () => {
    const env = testEnv({ RELAY_KEY: 'k-123' });
    expect((await get(env, '/relay/notams?ids=KMSY')).status).toBe(403);
    expect((await get(env, '/relay/notams?ids=KMSY', { 'X-Runup-Relay-Key': 'wrong' })).status).toBe(403);
    const r = await get(env, '/relay/notams?ids=KMSY', { 'X-Runup-Relay-Key': 'k-123' });
    expect(r.status).toBe(200);
    expect((await r.json()).status).toBe('not_connected'); // no FAA keys in tests
    // No key set at all: closed to everyone.
    expect((await get(testEnv(), '/relay/notams?ids=KMSY', { 'X-Runup-Relay-Key': '' })).status).toBe(403);
  });

  it('answers anyone once it is open, but only GETs to its own two addresses', async () => {
    const env = testEnv({ RELAY_OPEN: 'yes' });
    expect((await get(env, '/relay/notams?ids=KMSY')).status).toBe(200);
    expect((await get(env, '/relay/notams/status')).status).toBe(200);
    expect((await get(env, '/relay/other')).status).toBe(404);
    expect((await worker.fetch(new Request('https://x/relay/notams', { method: 'POST' }), env)).status).toBe(405);
    // The relay is all the Worker does.
    expect((await worker.fetch(new Request('https://x/api/notams?ids=KMSY'), env)).status).toBe(404);
  });

  it('turns away a computer that asks too often', async () => {
    let n = 0;
    const env = testEnv({ RELAY_OPEN: 'yes', RELAY_LIMIT: { limit: async () => ({ success: ++n <= 2 }) } });
    expect((await get(env, '/relay/notams?ids=KMSY')).status).toBe(200);
    expect((await get(env, '/relay/notams?ids=KMSY')).status).toBe(200);
    const r = await get(env, '/relay/notams?ids=KMSY');
    expect(r.status).toBe(429);
    expect(r.headers.get('Retry-After')).toBe('60');
  });
});
