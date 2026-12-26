import { DurableObject } from 'cloudflare:workers';
import { applyGithubSessionOperation, createGithubBroker } from './diagram-github-broker.mjs';

const { Response } = globalThis;

export class GithubSessions extends DurableObject {
  async fetch(request) {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const { operation, data } = await request.json();
    return this.ctx.blockConcurrencyWhile(async () => {
      const current = await this.ctx.storage.get('session');
      const next = applyGithubSessionOperation(current, operation, data);
      if (next) {
        await this.ctx.storage.put('session', next);
        await this.ctx.storage.setAlarm(next.expiresAt);
      } else {
        await this.ctx.storage.delete('session');
        await this.ctx.storage.deleteAlarm();
      }
      return Response.json(next);
    });
  }

  async alarm() {
    const current = await this.ctx.storage.get('session');
    if (current && current.expiresAt > Date.now()) await this.ctx.storage.setAlarm(current.expiresAt);
    else await this.ctx.storage.delete('session');
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/github/health') {
      return Response.json({ ok: true, configured: Boolean(env.LEDGERBOARD_GITHUB_CLIENT_SECRET) },
        { headers: { 'Cache-Control': 'no-store' } });
    }
    const origin = request.headers.get('origin');
    const allowed = (env.LEDGERBOARD_GITHUB_ORIGINS ?? '').split(',').map((value) => value.trim()).includes(origin);
    const cors = { 'Cache-Control': 'no-store', ...(allowed ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
      'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Requested-With, X-LedgerBoard-Session-Key' };
    if (request.method === 'OPTIONS') return new Response(null, { status: allowed ? 204 : 403, headers: cors });
    if (!env.LEDGERBOARD_GITHUB_CLIENT_SECRET) {
      return Response.json({ error: 'configuration-error' }, { status: 503, headers: cors });
    }
    const broker = createGithubBroker({
      clientId: env.LEDGERBOARD_GITHUB_CLIENT_ID,
      clientSecret: env.LEDGERBOARD_GITHUB_CLIENT_SECRET,
      redirectUri: env.LEDGERBOARD_GITHUB_REDIRECT_URI,
      origins: env.LEDGERBOARD_GITHUB_ORIGINS?.split(',').map((origin) => origin.trim()),
      store: {
        async mutate(id, operation, data = {}) {
          const object = env.GITHUB_SESSIONS.getByName(id);
          const response = await object.fetch('https://github-session.internal/', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation, data }),
          });
          if (!response.ok) throw new Error('GitHub session storage failed.');
          return response.json();
        },
      },
    });
    return broker.handle(request);
  },
};
