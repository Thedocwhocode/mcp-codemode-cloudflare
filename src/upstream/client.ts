// Callback do host para codemode.request(): roda fora do sandbox e é o único que vê a key.
import { PROJECTS } from '../config/load';
import type { Project } from '../config/types';
import { PROVIDERS, RouteError, type Method, type Provider } from '../providers';

export const LIMITS = { callsPerExecute: 50, timeoutMs: 15_000, maxResponseBytes: 1_000_000 } as const;

export type SecretBinding = { get(): Promise<string> };
// UPSTREAM: binding do Workers VPC (Dokploy privado). Os outros provedores usam fetch normal.
export type UpstreamEnv = { UPSTREAM?: Fetcher } & Record<string, unknown>;
export interface ProjectRequest {
  project?: string;
  method: Method;
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
}

/**
 * Recusa com uma mensagem para o modelo. A auditoria grava o `motivo`: quando a mensagem repete texto ainda não
 * validado (projeto, path, filtro), passe um motivo fixo, para esse texto não ir ao log nem ao banco.
 */
export class RequestError extends Error {
  constructor(
    message: string,
    readonly motivo: string = message,
  ) {
    super(message);
  }
}

/** Erro devolvido pela API do provedor: a mensagem pode conter texto da API, então a auditoria grava só o status. */
export class UpstreamError extends RequestError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function resolveProject(alias: unknown): [string, Project] {
  // Object.hasOwn: um alias como "constructor" ou "__proto__" não pode achar algo herdado do protótipo.
  const project = typeof alias === 'string' && Object.hasOwn(PROJECTS, alias) ? PROJECTS[alias] : undefined;
  if (!project) {
    throw new RequestError(`"project" inválido: ${JSON.stringify(alias)}. Válidos: ${Object.keys(PROJECTS).join(', ')}`, 'projeto inválido');
  }
  return [alias as string, project];
}

export function validatePath(provider: Provider, inner: unknown): string {
  if (typeof inner !== 'string' || !provider.pathPattern.test(inner)) {
    throw new RequestError(`"path" inválido para ${provider.label}: ${JSON.stringify(inner)}`, 'path inválido');
  }
  return inner;
}

export const REDACTED = '[REDACTED]';

export function redact(value: unknown, sensitive: RegExp): unknown {
  if (Array.isArray(value)) return value.map((v) => redact(v, sensitive));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, sensitive.test(k) && v !== null && v !== '' ? REDACTED : redact(v, sensitive)]),
    );
  }
  return value;
}

/** Texto bruto da API (logs, arquivos) chega ao modelo dentro de uma moldura com nonce: é dado, não instrução. */
export function frameUntrusted(text: string): string {
  const nonce = crypto.randomUUID().slice(0, 8);
  return `«dados-não-confiáveis ${nonce}»\n${text}\n«/dados-não-confiáveis ${nonce}»`;
}

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LIMITS.maxResponseBytes) {
      await reader.cancel();
      throw new RequestError(`resposta acima de ${LIMITS.maxResponseBytes} bytes; filtre a consulta`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
}

export async function callUpstream(
  env: UpstreamEnv,
  provider: Provider,
  project: Project,
  inner: string,
  opts: Pick<ProjectRequest, 'method' | 'query' | 'body'>,
): Promise<unknown> {
  if (!PROVIDERS[provider.id]) throw new RouteError(`provedor desconhecido: ${provider.id}`);
  const url = new URL(`${provider.baseUrl()}${inner}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));

  const key = await (env[project.keyBinding] as SecretBinding | undefined)?.get();
  if (!key) throw new RequestError('key do projeto não configurada');
  const init: RequestInit = {
    method: opts.method,
    headers: {
      [provider.authHeader]: `${provider.authPrefix}${key}`,
      accept: 'application/json',
      ...(opts.body !== undefined && { 'content-type': 'application/json' }),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(LIMITS.timeoutMs),
  };
  const res = await (provider.useVpc() && env.UPSTREAM ? env.UPSTREAM.fetch(url, init) : fetch(url, init));
  if (res.status === 429) {
    const retry = res.headers.get('retry-after');
    await res.body?.cancel();
    throw new UpstreamError(`${provider.label} limitou a taxa (429)${retry ? `; tente de novo em ${retry} s` : ''}. Não reenvie escritas`, 429);
  }
  const text = await readCapped(res);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    // Texto bruto (ou string JSON) é dado não confiável também no erro; objeto JSON passa pela redação.
    const detail =
      data === undefined || typeof data === 'string'
        ? frameUntrusted(String(data ?? text).slice(0, 300))
        : JSON.stringify(redact(data, provider.sensitiveFields)).slice(0, 500);
    throw new UpstreamError(`${provider.label} ${res.status} em ${inner}: ${detail}`, res.status);
  }
  if (data === undefined) return frameUntrusted(text);
  // Logs do Dokploy chegam como string JSON: também são texto bruto.
  if (typeof data === 'string') return frameUntrusted(data);
  return redact(data, provider.sensitiveFields);
}
