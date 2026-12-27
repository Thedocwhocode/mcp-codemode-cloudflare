// Registro dos provedores: como cada API é chamada, quais paths aceita e o que redigir na resposta.
// O path que o modelo usa sempre começa pelo prefixo do provedor ("/dokploy/project.all"); o Worker tira o
// prefixo, valida o resto contra o pathPattern do provedor e só então chama a API.
import { CONFIG } from '../config/load';
import type { ProviderId } from '../config/types';

export const PATH_PATTERNS = {
  rpc: /^\/[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/, // "/<router>.<procedure>"
  // REST com valores reais no lugar dos {params}: nunca host, "..", "//", query ou barra codificada.
  rest: /^(?!.*\.\.)(?!.*\/\/)(?!.*%2f)\/[A-Za-z0-9._~\-/]+$/i,
} as const;

// Campos que podem carregar segredo (inclui a lista do Dokploy/mcp: env, composeFile, sshKey…).
const COMMON_SENSITIVE = 'password|passphrase|secret|token|apikey|api_key|privatekey|private_key|sshkey|ssh_key|credentials?';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface Provider {
  id: ProviderId;
  prefix: string;
  label: string;
  methods: readonly Method[];
  pathPattern: RegExp;
  authHeader: string;
  authPrefix: string;
  sensitiveFields: RegExp;
  /** Parâmetros de path que identificam um recurso do projeto (escopo). */
  scopeParams: readonly string[];
  /** A própria key já é limitada ao projeto pelo provedor (keys com escopo do Dokploy v0.32). */
  keyScoped: boolean;
  /** Limite de chamadas por minuto por credencial (abaixo do limite publicado da API). */
  perMinute: number;
  baseUrl: () => string;
  /** Dokploy privado: binding do Workers VPC; demais: fetch público. */
  useVpc: () => boolean;
}

export const PROVIDERS: Readonly<Record<ProviderId, Provider>> = {
  dokploy: {
    id: 'dokploy',
    prefix: '/dokploy',
    label: 'Dokploy',
    methods: ['GET', 'POST'],
    pathPattern: PATH_PATTERNS.rpc,
    authHeader: 'x-api-key',
    authPrefix: '',
    // headers e webhookUrl: destinos de notificação (o segredo do nosso próprio webhook mora em headers).
    sensitiveFields: new RegExp(`^(env|buildArgs|buildSecrets|composeFile|headers|webhookUrl|.*(${COMMON_SENSITIVE}))$`, 'i'),
    scopeParams: [],
    keyScoped: true,
    perMinute: 600,
    baseUrl: () => CONFIG.providers.dokploy?.baseUrl ?? '',
    useVpc: () => (CONFIG.providers.dokploy?.via ?? 'vpc') === 'vpc',
  },
  cf: {
    id: 'cf',
    prefix: '/cf',
    label: 'Cloudflare',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    pathPattern: PATH_PATTERNS.rest,
    authHeader: 'authorization',
    authPrefix: 'Bearer ',
    sensitiveFields: new RegExp(`^(.*(${COMMON_SENSITIVE})|tunnel_secret|client_secret)$`, 'i'),
    scopeParams: ['account_id', 'zone_id', 'account_or_zone', 'account_or_zone_id'],
    keyScoped: false,
    perMinute: 200, // API: 1.200 por 5 min por token
    baseUrl: () => CONFIG.providers.cf?.baseUrl ?? 'https://api.cloudflare.com/client/v4',
    useVpc: () => false,
  },
  hostinger: {
    id: 'hostinger',
    prefix: '/hostinger',
    label: 'Hostinger',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    pathPattern: PATH_PATTERNS.rest,
    authHeader: 'authorization',
    authPrefix: 'Bearer ',
    sensitiveFields: new RegExp(`^(.*(${COMMON_SENSITIVE})|root_password|panel_password)$`, 'i'),
    scopeParams: ['virtualMachineId', 'domain'],
    keyScoped: false,
    perMinute: 80, // API: 90 por minuto, e o token tem o poder da conta inteira
    baseUrl: () => CONFIG.providers.hostinger?.baseUrl ?? 'https://developers.hostinger.com',
    useVpc: () => false,
  },
  // Histórico do próprio infra-cm: lido do D1 em src/core/request.ts, nunca por HTTP.
  infra: {
    id: 'infra',
    prefix: '/infra',
    label: 'infra-cm',
    methods: ['GET'],
    pathPattern: PATH_PATTERNS.rest,
    authHeader: '',
    authPrefix: '',
    sensitiveFields: /(?!)/,
    scopeParams: [],
    keyScoped: true,
    perMinute: Infinity,
    baseUrl: () => '',
    useVpc: () => false,
  },
};

/** "/cf/zones/abc" → { provider: cf, inner: "/zones/abc" }. Lança com uma mensagem útil se faltar o prefixo. */
export function routePath(path: unknown): { provider: Provider; inner: string } {
  if (typeof path === 'string') {
    for (const provider of Object.values(PROVIDERS)) {
      if (path.startsWith(`${provider.prefix}/`)) return { provider, inner: path.slice(provider.prefix.length) };
    }
  }
  throw new RouteError(
    `"path" sem prefixo de provedor: ${JSON.stringify(path)}. Use /dokploy/…, /cf/…, /hostinger/… ou /infra/… (ex.: "/dokploy/project.all")`,
  );
}

export class RouteError extends Error {}
