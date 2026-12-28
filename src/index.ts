import { createLegacyMcpHandler } from 'agents/mcp';
import { sendPending } from './alerts';
import { handleApi } from './api';
import { auditor } from './audit';
import { accessIdentity, type AccessEnv } from './auth/access';
import { receiveCloudflare, receiveDokploy, type EventsEnv } from './events/receive';
import { mcpServer, type McpEnv } from './mcp/server';

export { Approvals } from './policy/approvals';
export { RateLimiter } from './policy/ratelimit';
export { check, execute } from './core/request';

export type Env = AccessEnv & McpEnv & EventsEnv;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    const post = request.method === 'POST';
    // Única rota sem login do Access: a Cloudflare não manda service token, só o segredo do webhook.
    if (post && pathname === '/events/cloudflare') return receiveCloudflare(request, env, ctx);

    // Fail-closed: sem JWT válido do Access, nada responde (o Access já barra antes; isto cobre bypass).
    const who = await accessIdentity(request, env);
    if (!who) return new Response('forbidden', { status: 403 });
    if (post && pathname === '/events/dokploy') return receiveDokploy(request, env, ctx, who);
    if (pathname.startsWith('/api/')) return handleApi(request, env.DB, who);
    if (pathname === '/mcp') {
      // Só pessoas: um service token (webhook, n8n) nunca escreve nem aprova.
      if (!who.human) return new Response('forbidden', { status: 403 });
      const audit = auditor(env.DB, (p) => ctx.waitUntil(p));
      return createLegacyMcpHandler(mcpServer(env, who.user, audit), { route: '/mcp' })(request, env, ctx);
    }
    return new Response('not found', { status: 404 });
  },
  /** Cron de 5 min: reenvia os avisos que o Telegram não confirmou. */
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await sendPending(env);
  },
};
