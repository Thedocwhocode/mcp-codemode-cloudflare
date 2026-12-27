// Entrada dos webhooks. Quem não prova a origem recebe 403 e não gera nenhuma linha no banco.
import { CONFIG } from '../config/load';
import type { Identity } from '../auth/access';
import type { SecretBinding } from '../upstream/client';
import { fromCloudflare } from './cloudflare';
import { fromDokploy } from './dokploy';
import { saveEvent, type InfraEvent } from './store';

export interface EventsEnv {
  DB: D1Database;
  EVENTS_DOKPLOY?: SecretBinding;
  EVENTS_CLOUDFLARE?: SecretBinding;
}

const MAX_BODY_BYTES = 64 * 1024;
const reply = (status: number, resultado: string) => Response.json({ resultado }, { status });

/** Compara em tempo constante (pelo hash, para o tamanho também não vazar). Segredo ausente nunca confere. */
export async function secretMatches(given: string | null, binding: SecretBinding | undefined): Promise<boolean> {
  const expected = await binding?.get().catch(() => '');
  if (!given || !expected) return false;
  const hash = (s: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  const [a, b] = await Promise.all([hash(given), hash(expected)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** Lê o corpo até o limite; null se passar (o content-length pode mentir ou faltar). */
async function readBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return null;
  if (!request.body) return '';
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for await (const chunk of request.body as ReadableStream<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

async function ingest(request: Request, db: D1Database, normalize: (body: unknown) => InfraEvent | null): Promise<Response> {
  const text = await readBody(request);
  if (text === null) return reply(413, 'corpo acima de 64 KB');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return reply(400, 'JSON inválido');
  }
  const event = normalize(body);
  if (!event) return reply(400, 'formato desconhecido');
  try {
    return reply(200, (await saveEvent(db, event)) ? 'gravado' : 'repetido');
  } catch {
    // Só metadados: o texto do evento é externo e não vai para o log.
    console.error(JSON.stringify({ evento: 'infra-cm', falha: 'd1', fonte: event.fonte, tipo: event.tipo }));
    return reply(503, 'banco indisponível');
  }
}

/** Caminho público no Access: a única prova é o cf-webhook-auth. */
export async function receiveCloudflare(request: Request, env: EventsEnv): Promise<Response> {
  if (!CONFIG.events.cloudflare) return new Response('not found', { status: 404 });
  if (!(await secretMatches(request.headers.get('cf-webhook-auth'), env.EVENTS_CLOUDFLARE))) return new Response('forbidden', { status: 403 });
  return ingest(request, env.DB, fromCloudflare);
}

/** Atrás do Access: service token com "events:dokploy" e, além dele, o segredo do webhook. */
export async function receiveDokploy(request: Request, env: EventsEnv, who: Identity): Promise<Response> {
  if (!CONFIG.events.dokploy) return new Response('not found', { status: 404 });
  if (!who.can('events:dokploy') || !(await secretMatches(request.headers.get('x-infra-secret'), env.EVENTS_DOKPLOY))) {
    return new Response('forbidden', { status: 403 });
  }
  return ingest(request, env.DB, fromDokploy);
}
