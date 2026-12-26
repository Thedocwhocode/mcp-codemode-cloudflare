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
const d = cfg.deploy ?? {};
const missing = ['workerName', 'route', 'accessTeamDomain', 'accessAud', 'secretsStoreId'].filter((k) => !d[k]);
if (missing.length) {
  console.error(`infra.config.json: faltam em "deploy": ${missing.join(', ')}`);
  process.exit(1);
}
const usesVpc = (cfg.providers?.dokploy?.via ?? 'vpc') === 'vpc' && cfg.providers?.dokploy;
if (usesVpc && !d.dokployVpcServiceId) {
  console.error('Dokploy via VPC: falta deploy.dokployVpcServiceId');
  process.exit(1);
}

const template = parseJsonc(readFileSync('wrangler.jsonc', 'utf8'));
const out = {
  ...template,
  $schema: 'node_modules/wrangler/config-schema.json',
  name: d.workerName,
  alias: { 'infra-config': './infra.config.json' },
  routes: [{ pattern: d.route, custom_domain: true }],
  vars: { ...template.vars, ACCESS_TEAM_DOMAIN: d.accessTeamDomain, ACCESS_AUD: d.accessAud },
  secrets_store_secrets: Object.values(cfg.projects ?? {}).map((p) => ({
    binding: p.keyBinding,
    store_id: d.secretsStoreId,
    secret_name: p.secretName ?? p.keyBinding.toLowerCase(),
  })),
};
if (usesVpc) out.vpc_services = [{ binding: 'UPSTREAM', service_id: d.dokployVpcServiceId, remote: true }];
else delete out.vpc_services;

// Bindings repetidos (dois projetos com a mesma key) entram uma vez só.
out.secrets_store_secrets = [...new Map(out.secrets_store_secrets.map((s) => [s.binding, s])).values()];

writeFileSync(
  'wrangler.local.jsonc',
  `// GERADO por scripts/render-wrangler.mjs a partir do infra.config.json. Não edite: rode npm run config:render.\n${JSON.stringify(out, null, 2)}\n`,
);
console.log(`wrangler.local.jsonc: Worker "${out.name}" em ${d.route}, ${out.secrets_store_secrets.length} keys, Dokploy ${usesVpc ? 'via VPC' : 'via fetch'}`);
