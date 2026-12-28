// Gera wrangler.local.jsonc (fora do git) a partir do infra.config.json e do modelo wrangler.jsonc.
// É este arquivo que `npm run deploy` usa: a configuração da instalação nunca precisa entrar no repositório.
// Uso: node scripts/render-wrangler.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseJsonc } from './lib/jsonc.mjs';

if (!existsSync('infra.config.json')) {
  console.error('falta infra.config.json (copie infra.config.example.json ou rode npm run config:migrate)');
  process.exit(1);
}
const cfg = JSON.parse(readFileSync('infra.config.json', 'utf8'));

// Mesmo esquema que o Worker aplica ao subir (Node 22.18+ importa o .ts direto).
const { configSchema } = await import('../src/config/types.ts');
const parsed = configSchema.safeParse(cfg);
if (!parsed.success) {
  console.error(`infra.config.json inválido:\n- ${parsed.error.issues.map((i) => `${i.path.join('.') || '(raiz)'}: ${i.message}`).join('\n- ')}`);
  process.exit(1);
}

// Um binding aponta para um segredo só: se dois projetos usam o mesmo binding com segredos diferentes,
// um deles rodaria com a key do outro (e o Dokploy usa a key para limitar o projeto).
const secretOf = new Map();
for (const [alias, p] of Object.entries(cfg.projects ?? {})) {
  const secret = p.secretName ?? p.keyBinding.toLowerCase();
  const prev = secretOf.get(p.keyBinding);
  if (prev && prev.secret !== secret) {
    console.error(`keyBinding ${p.keyBinding} aponta para "${prev.secret}" (${prev.alias}) e "${secret}" (${alias}): use um binding por segredo`);
    process.exit(1);
  }
  secretOf.set(p.keyBinding, { secret, alias });
}
const d = cfg.deploy ?? {};
const missing = ['workerName', 'route', 'accessTeamDomain', 'accessAud', 'secretsStoreId'].filter((k) => !d[k]);
if (missing.length) {
  console.error(`infra.config.json: faltam em "deploy": ${missing.join(', ')}`);
  process.exit(1);
}
if (!d.d1DatabaseId) {
  console.error('infra.config.json: falta deploy.d1DatabaseId (eventos e auditoria). Crie o banco com:\n  npx wrangler d1 create infra-cm\ne copie o database_id.');
  process.exit(1);
}
const usesVpc = (cfg.providers?.dokploy?.via ?? 'vpc') === 'vpc' && cfg.providers?.dokploy;
if (usesVpc && !d.dokployVpcServiceId) {
  console.error('Dokploy via VPC: falta deploy.dokployVpcServiceId');
  process.exit(1);
}

const template = parseJsonc(readFileSync('wrangler.jsonc', 'utf8'));
// Segredos dos webhooks e do bot: só os ligados (um binding para segredo inexistente faz o deploy falhar).
const eventSecrets = ['dokploy', 'cloudflare']
  .filter((s) => parsed.data.events[s])
  .map((s) => ({ binding: `EVENTS_${s.toUpperCase()}`, store_id: d.secretsStoreId, secret_name: `events_${s}` }));
if (parsed.data.telegram) eventSecrets.push({ binding: 'TELEGRAM_BOT_TOKEN', store_id: d.secretsStoreId, secret_name: 'telegram_bot_token' });
const out = {
  ...template,
  $schema: 'node_modules/wrangler/config-schema.json',
  name: d.workerName,
  alias: { 'infra-config': './infra.config.json' },
  routes: [{ pattern: d.route, custom_domain: true }],
  vars: { ...template.vars, ACCESS_TEAM_DOMAIN: d.accessTeamDomain, ACCESS_AUD: d.accessAud },
  // Reenvio dos avisos. Lista vazia também apaga o cron de um deploy anterior.
  triggers: { crons: parsed.data.telegram ? ['*/5 * * * *'] : [] },
  d1_databases: template.d1_databases.map((db) => ({ ...db, database_id: d.d1DatabaseId })),
  secrets_store_secrets: [
    ...Object.values(cfg.projects ?? {}).map((p) => ({
      binding: p.keyBinding,
      store_id: d.secretsStoreId,
      secret_name: p.secretName ?? p.keyBinding.toLowerCase(),
    })),
    ...eventSecrets,
  ],
};
if (usesVpc) out.vpc_services = [{ binding: 'UPSTREAM', service_id: d.dokployVpcServiceId, remote: true }];
else delete out.vpc_services;

// Bindings repetidos com o mesmo segredo (dois projetos com a mesma key) entram uma vez só.
out.secrets_store_secrets = [...new Map(out.secrets_store_secrets.map((s) => [s.binding, s])).values()];

writeFileSync(
  'wrangler.local.jsonc',
  `// GERADO por scripts/render-wrangler.mjs a partir do infra.config.json. Não edite: rode npm run config:render.\n${JSON.stringify(out, null, 2)}\n`,
);
console.log(`wrangler.local.jsonc: Worker "${out.name}" em ${d.route}, ${out.secrets_store_secrets.length} keys, Dokploy ${usesVpc ? 'via VPC' : 'via fetch'}`);
