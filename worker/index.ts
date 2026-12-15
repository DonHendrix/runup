// The Runup NOTAM relay: a small Cloudflare Worker that keeps a copy of the FAA's NOTAMs
// and shares it, read-only, with Runup for Windows.
//
//   /relay/notams          NOTAMs for airports and along a route (relay.ts)
//   /relay/notams/status   how up to date the copy is
//
// The timer in wrangler.toml ([triggers] crons) runs `scheduled` below, which keeps the
// NOTAM copy up to date from the FAA's NMS-API (notamSync.ts).
import type { D1Like } from './db';
import { syncNotams } from './notamSync';
import { relay, type RelayEnv } from './relay';

export interface Env extends RelayEnv {
  DB: D1Like;
}

const text = (body: string, status: number) => new Response(body, { status, headers: { 'Content-Type': 'text/plain' } });

export default {
  async fetch(request: Request, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    if (!new URL(request.url).pathname.startsWith('/relay/')) {
      return text('This is the Runup NOTAM relay, for the Runup desktop app: https://github.com/DonHendrix/runup', 404);
    }
    try {
      return await relay(request, env, ctx);
    } catch (e) {
      console.error(e);
      return new Response(JSON.stringify({ error: 'Something went wrong in the relay' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  },

  async scheduled(_controller: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
    ctx.waitUntil(syncNotams(env).then((what) => console.log(`NOTAMs ${what}`)));
  },
};
