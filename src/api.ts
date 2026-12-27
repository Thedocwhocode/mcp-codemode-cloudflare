// API REST só de leitura, para o painel (pessoa) e o n8n (service token com "api:read"). A auditoria é só para pessoas.
import type { Identity } from './auth/access';
import { listAudit, listEvents } from './history';
import { RequestError } from './upstream/client';

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function handleApi(request: Request, db: D1Database, who: Identity): Promise<Response> {
  const url = new URL(request.url);
  const route = { '/api/events': listEvents, '/api/audit': listAudit }[url.pathname];
  if (!route) return json({ erro: 'não encontrado' }, 404);
  const allowed = who.human || (route === listEvents && who.can('api:read'));
  if (!allowed) return json({ erro: 'sem permissão' }, 403);
  if (request.method !== 'GET') return json({ erro: 'só GET' }, 405);
  try {
    return json(await route(db, Object.fromEntries(url.searchParams)));
  } catch (e) {
    if (e instanceof RequestError) return json({ erro: e.message }, 400);
    console.error(JSON.stringify({ api: 'infra-cm', falha: 'd1', rota: url.pathname }));
    return json({ erro: 'banco indisponível' }, 503);
  }
}
