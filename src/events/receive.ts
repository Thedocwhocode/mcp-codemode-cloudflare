// Entrada dos webhooks. Quem não prova a origem recebe 403 e não gera nenhuma linha no banco.
import { sendPending, type AlertsEnv } from '../alerts';
import { CONFIG } from '../config/load';
import type { Identity } from '../auth/access';
import type { SecretBinding } from '../upstream/client';
import { fromCloudflare } from './cloudflare';
import { fromDokploy } from './dokploy';
import { saveEvent, type InfraEvent } from './store';

export interface EventsEnv extends AlertsEnv {
  EVENTS_DOKPLOY?: SecretBinding;
  EVENTS_CLOUDFLARE?: SecretBinding;
}

// Dokploy: o errorMessage vem inteiro no corpo e não há reenvio, então o limite é folgado (a rota exige service token).
const MAX_BODY_BYTES = { dokploy: 2 * 1024 * 1024, cloudflare: 64 * 1024 } as const;
type Fonte = keyof typeof MAX_BODY_BYTES;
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
async function readBody(request: Request, max: number): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > max) return null;
  if (!request.body) return '';
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for await (const chunk of request.body as ReadableStream<Uint8Array>) {
    size += chunk.byteLength;
    if (size > max) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

async function ingest(request: Request, env: EventsEnv, ctx: ExecutionContext, fonte: Fonte, normalize: (body: unknown) => InfraEvent | null): Promise<Response> {
  // Um evento recusado se perde (a fonte não reenvia): fica no log, só com metadados.
  const refuse = (status: number, motivo: string) => {
    console.error(JSON.stringify({ evento: 'infra-cm', falha: 'recusado', fonte, status, motivo }));
    return reply(status, motivo);
  };
  const text = await readBody(request, MAX_BODY_BYTES[fonte]);
  if (text === null) return refuse(413, `corpo acima de ${MAX_BODY_BYTES[fonte] / 1024} KB`);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return refuse(400, 'JSON inválido');
  }
  const event = normalize(body);
  if (!event) return refuse(400, 'formato desconhecido');
  try {
    const saved = await saveEvent(env.DB, event);
    // Depois da resposta: o Telegram lento ou fora não atrasa nem derruba o webhook.
    if (saved) ctx.waitUntil(sendPending(env));
    return reply(200, saved ? 'gravado' : 'repetido');
  } catch {
    // Só metadados: o texto do evento é externo e não vai para o log.
    console.error(JSON.stringify({ evento: 'infra-cm', falha: 'd1', fonte: event.fonte, tipo: event.tipo }));
    return reply(503, 'banco indisponível');
  }
}

/** Caminho público no Access: a única prova é o cf-webhook-auth. */
export async function receiveCloudflare(request: Request, env: EventsEnv, ctx: ExecutionContext): Promise<Response> {
  if (!CONFIG.events.cloudflare) return new Response('not found', { status: 404 });
  if (!(await secretMatches(request.headers.get('cf-webhook-auth'), env.EVENTS_CLOUDFLARE))) return new Response('forbidden', { status: 403 });
  return ingest(request, env, ctx, 'cloudflare', fromCloudflare);
}

/** Atrás do Access: service token com "events:dokploy" e, além dele, o segredo do webhook. */
export async function receiveDokploy(request: Request, env: EventsEnv, ctx: ExecutionContext, who: Identity): Promise<Response> {
  if (!CONFIG.events.dokploy) return new Response('not found', { status: 404 });
  if (!who.can('events:dokploy') || !(await secretMatches(request.headers.get('x-infra-secret'), env.EVENTS_DOKPLOY))) {
    return new Response('forbidden', { status: 403 });
  }
  return ingest(request, env, ctx, 'dokploy', fromDokploy);
}
