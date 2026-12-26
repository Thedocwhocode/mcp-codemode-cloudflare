// Migra uma instalação do dokploy-cm para o infra-cm: lê os arquivos ANTIGOS (projects.ts, api.ts e
// wrangler.jsonc) de uma pasta de backup e gera o infra.config.json. Mantém o nome do Worker, para que o
// deploy substitua o dokploy-cm no lugar (mesma rota, mesmos Durable Objects) em vez de criar um segundo.
// Uso: node scripts/migrate-config.mjs <pasta-do-backup> [--force]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJsonc } from './lib/jsonc.mjs';

const [dir, flag] = process.argv.slice(2);
if (!dir) {
  console.error('uso: node scripts/migrate-config.mjs <pasta-com-projects.ts-api.ts-wrangler.jsonc> [--force]');
  process.exit(2);
}
if (existsSync('infra.config.json') && flag !== '--force') {
  console.error('infra.config.json já existe; use --force para sobrescrever');
  process.exit(1);
}
const read = (name) => {
  const file = join(dir, name);
  if (!existsSync(file)) {
    console.error(`falta ${file}`);
    process.exit(1);
  }
  return readFileSync(file, 'utf8');
};

const projectsSrc = read('projects.ts');
const apiSrc = read('api.ts');
const wrangler = parseJsonc(read('wrangler.jsonc'));

const secretNames = Object.fromEntries((wrangler.secrets_store_secrets ?? []).map((s) => [s.binding, s.secret_name]));
const storeIds = [...new Set((wrangler.secrets_store_secrets ?? []).map((s) => s.store_id))];
const projects = {};
const re = /^\s*['"]?([A-Za-z0-9_-]+)['"]?\s*:\s*\{\s*keyBinding:\s*['"]([A-Z0-9_]+)['"]\s*,\s*mode:\s*['"](readonly|readwrite)['"]\s*,\s*description:\s*['"]([^'"]*)['"]/gm;
for (const m of projectsSrc.matchAll(re)) {
  const [, alias, keyBinding, mode, description] = m;
  const name = alias.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  projects[`dokploy:${name}`] = {
    keyBinding,
    ...(secretNames[keyBinding] && { secretName: secretNames[keyBinding] }),
    mode,
    description,
  };
}
if (!Object.keys(projects).length) {
  console.error('nenhum projeto encontrado em projects.ts');
  process.exit(1);
}

const baseUrl = apiSrc.match(/baseUrl:\s*['"]([^'"]+)['"]/)?.[1];
const vpc = (wrangler.vpc_services ?? []).find((v) => v.binding === 'UPSTREAM');
const route = (wrangler.routes ?? []).map((r) => r.pattern ?? r)[0];

const config = {
  providers: { dokploy: { baseUrl, via: vpc ? 'vpc' : 'fetch' } },
  projects,
  deploy: {
    workerName: wrangler.name,
    route,
    accessTeamDomain: wrangler.vars?.ACCESS_TEAM_DOMAIN,
    accessAud: wrangler.vars?.ACCESS_AUD,
    secretsStoreId: storeIds[0],
    ...(vpc && { dokployVpcServiceId: vpc.service_id }),
  },
};
writeFileSync('infra.config.json', `${JSON.stringify(config, null, 2)}\n`);
console.log(`infra.config.json: ${Object.keys(projects).length} projetos (${Object.keys(projects).join(', ')})`);
console.log(`Worker "${wrangler.name}" mantido: o deploy substitui o dokploy-cm no mesmo lugar.`);
if (storeIds.length > 1) console.warn(`atenção: ${storeIds.length} Secrets Stores diferentes; usei ${storeIds[0]}`);
console.log('Próximo: adicione os projetos cf:* e hostinger:* (veja infra.config.example.json) e rode npm run config:render');
