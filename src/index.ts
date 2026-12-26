import { createLegacyMcpHandler } from 'agents/mcp';
import { accessIdentity, type AccessEnv } from './auth/access';
import { mcpServer, type McpEnv } from './mcp/server';

export { Approvals } from './policy/approvals';
export { RateLimiter } from './policy/ratelimit';
export { check, execute } from './core/request';

export type Env = AccessEnv & McpEnv;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Fail-closed: sem JWT válido do Access, nada responde (o Access já barra antes; isto cobre bypass).
    const user = await accessIdentity(request, env);
    if (!user) return new Response('forbidden', { status: 403 });
    if (new URL(request.url).pathname === '/mcp') {
      return createLegacyMcpHandler(mcpServer(env, user), { route: '/mcp' })(request, env, ctx);
    }
    return new Response('not found', { status: 404 });
  },
};
