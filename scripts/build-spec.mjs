// Junta os specs dos provedores num OpenAPI só, com um prefixo por provedor (/dokploy, /cf, /hostinger, /infra).
// Corta cada spec ao que o infra-cm usa: o spec inteiro vai embutido em cada sandbox, então tamanho é custo.
// Entrada: spec/raw/<provedor>.json (baixado por `npm run spec:pull`, fora do git). Saída: spec/openapi.json.
// Uso: node scripts/build-spec.mjs
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const HTTP = ['get', 'post', 'put', 'patch', 'delete'];
const MAX_BYTES = 1_500_000;
const short = (s, n = 300) => (typeof s === 'string' && s.length > n ? `${s.slice(0, n)}…` : s);

// ── O que entra de cada provedor ────────────────────────────────────────────────────────────────
const CF_TAGS = new Set([
  'Accounts', 'Zone', 'DNS Records for a Zone', 'Cloudflare Tunnel', 'Cloudflare Tunnel Configuration',
  'Access applications', 'Notification policies', 'Notification webhooks', 'Notification Alert Types',
  'Notification History', 'Worker Script', 'Worker Deployments', 'Worker Versions', 'Certificate Packs',
  'Universal SSL Settings for a Zone', 'SSL Verification', 'User API Tokens',
]);
// Dentro das tags acima, fora: criar/apagar zona e trocar plano (cobrança), criar/rolar tokens (credencial),
// subir código de Worker (deploy é pelo Dokploy/CI, não pelo agente), GraphQL (escopo invisível no path).
const CF_DROP = [
  /^post \/zones$/, /^delete \/zones\/\{zone_id\}$/, /^patch \/zones\/\{zone_id\}$/, /\/rate_plan/, /\/subscription/,
  /^(post|put|delete) \/user\/tokens/, /^get \/user\/tokens(?!\/verify)/, /^(put|patch|post) .*\/workers\/scripts\/\{script_name\}(\/content|\/versions)?$/,
  /\/graphql/, /^post \/accounts$/, /^delete \/accounts\//,
  // credenciais e superfícies sem uso: token do Tunnel, segredos de Worker, WARP, mover conta, uploads
  /\/token$/, /\/secrets/, /\/warp_connector/, /\/move$/, /\/organizations/, /assets-upload-session|\/assets\/upload/,
];
const HOSTINGER_KEEP = /^\/api\/(vps|dns)\//;
// Cobrança, reinstalação e credenciais ficam fora: o token da Hostinger tem o poder da conta inteira.
const HOSTINGER_DROP = [
  /^post \/api\/vps\/v1\/virtual-machines$/, /\/setup$/, /\/recreate$/, /root-password|panel-password/,
  /post-install-scripts/, /public-keys/, /\/ssh-keys/, /\/ptr\//, /\/nameservers$/, /\/hostname$/,
];

const PROVIDERS = [
  { id: 'dokploy', file: 'spec/raw/dokploy.json', fallback: 'spec/sources/dokploy.trimmed.json', keep: () => true },
  {
    id: 'cf',
    file: 'spec/raw/cloudflare.json',
    keep: (path, method, op) => (op.tags ?? []).some((t) => CF_TAGS.has(t)) && !CF_DROP.some((r) => r.test(`${method} ${path}`)),
  },
  {
    id: 'hostinger',
    file: 'spec/raw/hostinger.json',
    keep: (path, method) => HOSTINGER_KEEP.test(path) && !HOSTINGER_DROP.some((r) => r.test(`${method} ${path}`)),
  },
  // Histórico do próprio infra-cm (src/history.ts): spec escrito à mão, no repositório.
  { id: 'infra', file: 'spec/sources/infra.json', keep: () => true },
];

// ── $ref: renomeia components com o prefixo do provedor e copia só o que é usado ─────────────────
function renameRef(ref, prefix, found) {
  const [, , kind, name] = ref.split('/');
  found.add(`${kind}/${name}`);
  return `#/components/${kind}/${prefix}_${name}`;
}

function rewriteRefs(node, prefix, found) {
  if (Array.isArray(node)) return node.map((n) => rewriteRefs(n, prefix, found));
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === '$ref' && typeof v === 'string' && v.startsWith('#/components/')) {
      out.$ref = renameRef(v, prefix, found);
    } else if (k === 'discriminator' && v && typeof v === 'object' && v.mapping) {
      // mapping aponta para schemas por string, fora de $ref: renomeia e inclui os alvos também.
      out.discriminator = {
        ...v,
        mapping: Object.fromEntries(
          Object.entries(v.mapping).map(([key, ref]) => [key, typeof ref === 'string' && ref.startsWith('#/components/') ? renameRef(ref, prefix, found) : ref]),
        ),
      };
    } else if (k === 'example' || k === 'examples' || k === 'x-stainless-terraform-configurability') {
      // exemplos e metadados de geradores só ocupam espaço
    } else if (k === 'description' && typeof v === 'string') {
      out.description = short(v, 200);
    } else {
      out[k] = rewriteRefs(v, prefix, found);
    }
  }
  return out;
}

function trimProvider(raw, { id, keep }) {
  const paths = {};
  const found = new Set();
  for (const [path, item] of Object.entries(raw.paths ?? {})) {
    const shared = item.parameters ?? [];
    for (const method of Object.keys(item).filter((m) => HTTP.includes(m))) {
      const op = item[method];
      if (op.deprecated || !keep(path, method, op)) continue;
      const params = [...shared.filter((s) => !(op.parameters ?? []).some((p) => p.name === s.name && p.in === s.in)), ...(op.parameters ?? [])]
        // parâmetros de header (auth, idioma) são do host, não do modelo
        .filter((p) => p.in !== 'header');
      const slim = Object.fromEntries(
        Object.entries({
          operationId: op.operationId,
          tags: op.tags,
          summary: op.summary,
          description: short(op.description),
          parameters: params.length ? params : undefined,
          requestBody: op.requestBody,
        }).filter(([, v]) => v !== undefined),
      );
      (paths[`/${id}${path}`] ??= {})[method] = rewriteRefs(slim, id, found);
    }
  }
  // Fecho transitivo dos components referenciados.
  const components = {};
  const queue = [...found];
  const done = new Set();
  while (queue.length) {
    const key = queue.pop();
    if (done.has(key)) continue;
    done.add(key);
    const [kind, name] = key.split('/');
    const def = raw.components?.[kind]?.[name];
    if (def === undefined) continue;
    const more = new Set();
    (components[kind] ??= {})[`${id}_${name}`] = rewriteRefs(def, id, more);
    for (const m of more) if (!done.has(m)) queue.push(m);
  }
  return { paths, components, version: raw.info?.version ?? '?' };
}

const merged = { openapi: '3.0.3', info: { title: 'infra-cm', version: '1', description: '' }, paths: {}, components: {} };
const sources = {};
for (const p of PROVIDERS) {
  const file = existsSync(p.file) ? p.file : p.fallback;
  if (!file || !existsSync(file)) {
    console.error(`${p.id}: falta ${p.file}. Rode: npm run spec:pull`);
    process.exit(1);
  }
  const text = readFileSync(file, 'utf8');
  const { paths, components, version } = trimProvider(JSON.parse(text), p);
  Object.assign(merged.paths, paths);
  for (const [kind, defs] of Object.entries(components)) Object.assign((merged.components[kind] ??= {}), defs);
  const ops = Object.values(paths).reduce((n, item) => n + Object.keys(item).length, 0);
  sources[p.id] = { file, version, sha256: createHash('sha256').update(text).digest('hex').slice(0, 16), operations: ops };
}
merged.info.description = Object.entries(sources)
  .map(([id, s]) => `${id} ${s.version}: ${s.operations} operações`)
  .join('; ');

const json = JSON.stringify(merged);
const bytes = Buffer.byteLength(json, 'utf8'); // bytes de verdade: descrições têm acentos e "…"
console.log(sources);
console.log(`spec/openapi.json: ${Object.keys(merged.paths).length} paths, ${bytes} bytes (máximo ${MAX_BYTES})`);
if (bytes > MAX_BYTES) {
  console.error('spec acima do limite: corte mais tags ou operações (nada foi gravado)');
  process.exit(1);
}
writeFileSync('spec/openapi.json', json);
writeFileSync('spec/sources.json', `${JSON.stringify(sources, null, 2)}\n`);
