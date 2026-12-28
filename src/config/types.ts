// Formato do infra.config.json: tudo o que muda de uma instalação para outra. Nada aqui é segredo
// (keys ficam no Secrets Store, copiadas do OpenBao); IDs de conta, zona e VM não são credenciais.
import { z } from 'zod';

export const PROVIDER_IDS = ['dokploy', 'cf', 'hostinger'] as const;
/** Provedores externos da configuração, mais o embutido "infra" (histórico no D1). */
export type ProviderId = (typeof PROVIDER_IDS)[number] | 'infra';
export type Mode = 'readonly' | 'readwrite';

// O que uma máquina (service token do Access) pode fazer. Nenhuma permissão dá acesso ao /mcp.
export const SERVICE_PERMISSIONS = ['events:dokploy', 'api:read'] as const;
export type ServicePermission = (typeof SERVICE_PERMISSIONS)[number];

const binding = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,63}$/, 'binding em MAIÚSCULAS_COM_UNDERSCORE')
  .refine((b) => !/^(DB|LOADER|UPSTREAM|APPROVALS|RATE_LIMITER|EVENTS_.*|ACCESS_.*|TELEGRAM_.*)$/.test(b), 'nome de binding reservado pelo Worker');

// Segredos do próprio infra-cm: um projeto com o mesmo nome dividiria o valor com o bot, os webhooks ou o openbao-sync.
const OWN_SECRETS = ['events_dokploy', 'events_cloudflare', 'telegram_bot_token', 'cf_secrets_store_write'];

export const projectSchema = z.object({
  // Nome do binding do Secrets Store com a key deste projeto (e, no OpenBao, secret/infra-cm/<secretName>).
  keyBinding: binding,
  secretName: z.string().regex(/^[a-z0-9_-]{1,64}$/).refine((s) => !OWN_SECRETS.includes(s), 'nome de segredo reservado pelo infra-cm').optional(),
  mode: z.enum(['readonly', 'readwrite']),
  description: z.string().max(200).default(''),
  // Só Dokploy: nome exato do projeto lá, quando o alias não é o próprio nome (liga os eventos ao projeto).
  dokployProject: z.string().min(1).max(120).optional(),
  // IDs que este projeto pode tocar, por nome de parâmetro do path: zone_id, account_id, virtualMachineId, domain…
  scope: z.record(z.string(), z.array(z.string().min(1))).default({}),
});
export type Project = z.infer<typeof projectSchema> & { alias: string; provider: ProviderId };

export const configSchema = z
  .object({
    providers: z
      .object({
        dokploy: z.object({ baseUrl: z.url(), via: z.enum(['vpc', 'fetch']).default('vpc') }).optional(),
        cf: z.object({ baseUrl: z.url().default('https://api.cloudflare.com/client/v4') }).optional(),
        hostinger: z.object({ baseUrl: z.url().default('https://developers.hostinger.com') }).optional(),
      })
      .strict(),
    projects: z.record(z.string().regex(/^(dokploy|cf|hostinger):[a-z0-9][a-z0-9-]{0,40}$/, 'alias "provedor:nome"'), projectSchema),
    // Webhooks aceitos. Desligado = a rota não existe (404).
    events: z.strictObject({ dokploy: z.boolean().default(false), cloudflare: z.boolean().default(false) }).default({ dokploy: false, cloudflare: false }),
    // Avisos no Telegram (só saída). O token do bot fica no segredo telegram_bot_token; o ID da conversa não é segredo.
    telegram: z.strictObject({ chatId: z.string().regex(/^-?\d{1,20}$/, 'ID numérico da conversa, entre aspas') }).optional(),
    // Service tokens do Access: Client ID ("….access") → permissões. Fora da lista = sem acesso a nada.
    services: z.record(z.string().min(1), z.array(z.enum(SERVICE_PERMISSIONS)).min(1)).default({}),
    // Só para scripts/render-wrangler.mjs (rota, Access, Secrets Store, D1, VPC). O Worker não lê esta parte.
    deploy: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((cfg, ctx) => {
    for (const alias of Object.keys(cfg.projects)) {
      const provider = alias.split(':')[0] as (typeof PROVIDER_IDS)[number];
      if (!cfg.providers[provider]) ctx.addIssue({ code: 'custom', message: `projeto "${alias}": provedor "${provider}" não está em providers` });
    }
  });
export type InfraConfig = z.infer<typeof configSchema>;
