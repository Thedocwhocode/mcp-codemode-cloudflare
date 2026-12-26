// Formato do infra.config.json: tudo o que muda de uma instalação para outra. Nada aqui é segredo
// (keys ficam no Secrets Store, copiadas do OpenBao); IDs de conta, zona e VM não são credenciais.
import { z } from 'zod';

export const PROVIDER_IDS = ['dokploy', 'cf', 'hostinger'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
export type Mode = 'readonly' | 'readwrite';

const binding = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, 'binding em MAIÚSCULAS_COM_UNDERSCORE');

export const projectSchema = z.object({
  // Nome do binding do Secrets Store com a key deste projeto (e, no OpenBao, secret/infra-cm/<secretName>).
  keyBinding: binding,
  secretName: z.string().regex(/^[a-z0-9_-]{1,64}$/).optional(),
  mode: z.enum(['readonly', 'readwrite']),
  description: z.string().max(200).default(''),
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
    // Só para scripts/render-wrangler.mjs (rota, Access, Secrets Store, VPC). O Worker não lê esta parte.
    deploy: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((cfg, ctx) => {
    for (const alias of Object.keys(cfg.projects)) {
      const provider = alias.split(':')[0] as ProviderId;
      if (!cfg.providers[provider]) ctx.addIssue({ code: 'custom', message: `projeto "${alias}": provedor "${provider}" não está em providers` });
    }
  });
export type InfraConfig = z.infer<typeof configSchema>;
