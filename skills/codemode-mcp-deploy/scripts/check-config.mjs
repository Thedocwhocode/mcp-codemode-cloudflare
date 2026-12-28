#!/usr/bin/env node
// Pre-deploy check for an infra-cm checkout (Dokploy + Cloudflare + Hostinger behind one Code Mode MCP).
// Reads local files only: no network, no secrets, no writes.
// Usage: node check-config.mjs [path-to-repo]   (default: current directory)
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const results = [];
const ok = (msg) => results.push(['ok', msg]);
const warn = (msg) => results.push(['warn', msg]);
const fail = (msg) => results.push(['fail', msg]);
const has = (rel) => existsSync(join(root, rel));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

// JSONC: drop // and /* */ comments and trailing commas, both only outside strings.
function parseJsonc(text) {
  return JSON.parse(stripTrailingCommas(stripComments(text)));
}

function stripComments(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i === -1) break;
      i++;
    } else out += c;
  }
  return out;
}

// Vírgula seguida (só com espaço no meio) de } ou ] sai; vírgula dentro de string fica.
const CLOSER = /\s*[}\]]/y;
function stripTrailingCommas(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === ',' && ((CLOSER.lastIndex = i + 1), CLOSER.test(text))) {
      // pula a vírgula final
    } else out += c;
  }
  return out;
}

const PLACEHOLDER = /ID-D[AO]-|^0{8}-|COLE-O|SEU-|YOUR|exemplo\.com|^0+$/i;
const SCOPE_PARAMS = { cf: ['account_id', 'zone_id'], hostinger: ['virtualMachineId', 'domain'] };

// 0. Leftovers from the old single-API layout
if (has('src/config/projects.ts') || has('src/config/api.ts')) {
  fail('src/config/projects.ts or api.ts still exists: migration incomplete. Back them up, then run npm run config:migrate <backup-dir>');
}

// 1. infra.config.json
let cfg = null;
if (!has('infra.config.json')) {
  fail('missing infra.config.json (copy infra.config.example.json, or run npm run config:migrate <backup-dir>)');
} else {
  try {
    cfg = JSON.parse(read('infra.config.json'));
  } catch (e) {
    fail(`infra.config.json does not parse: ${e.message}`);
  }
}
if (cfg) {
  const projects = Object.entries(cfg.projects ?? {});
  if (!projects.length) fail('infra.config.json has no projects');
  for (const [alias, p] of projects) {
    // Same limits as src/config/types.ts: up to 41 characters after the prefix.
    const m = alias.match(/^(dokploy|cf|hostinger):[a-z0-9][a-z0-9-]{0,40}$/);
    if (!m) {
      fail(`project "${alias}": alias must be "dokploy:name", "cf:name" or "hostinger:name" (name: a-z, 0-9, -, up to 41 characters)`);
      continue;
    }
    const provider = m[1];
    if (!cfg.providers?.[provider]) fail(`project "${alias}": provider "${provider}" missing in providers`);
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(p.keyBinding ?? '')) fail(`project "${alias}": keyBinding must be UPPER_SNAKE_CASE, up to 64 characters`);
    if (p.secretName !== undefined && !/^[a-z0-9_-]{1,64}$/.test(p.secretName)) fail(`project "${alias}": secretName must be a-z, 0-9, _ or -, up to 64 characters`);
    if (['events_dokploy', 'events_cloudflare', 'telegram_bot_token', 'cf_secrets_store_write'].includes(p.secretName)) fail(`project "${alias}": secretName "${p.secretName}" is reserved by infra-cm`);
    if (!['readonly', 'readwrite'].includes(p.mode)) fail(`project "${alias}": mode must be readonly or readwrite`);
    const scopeNames = SCOPE_PARAMS[provider];
    if (scopeNames) {
      const scope = p.scope ?? {};
      const listed = scopeNames.filter((n) => (scope[n] ?? []).length);
      if (!listed.length) warn(`project "${alias}": no scope (${scopeNames.join(', ')}); every call with those IDs will be refused`);
      for (const n of listed) if (scope[n].some((v) => PLACEHOLDER.test(v))) fail(`project "${alias}": scope.${n} still has a placeholder`);
    }
  }
  // One binding must point to one stored secret; otherwise one project would run with another project's key.
  const secretOf = new Map();
  for (const [alias, p] of projects) {
    const secret = p.secretName ?? String(p.keyBinding ?? '').toLowerCase();
    const prev = secretOf.get(p.keyBinding);
    if (prev && prev.secret !== secret) fail(`keyBinding ${p.keyBinding} points to "${prev.secret}" (${prev.alias}) and "${secret}" (${alias}): use one binding per secret`);
    else secretOf.set(p.keyBinding, { secret, alias });
  }
  ok(`projects: ${projects.map(([a, p]) => `${a} (${p.mode})`).join(', ')}`);

  const d = cfg.deploy ?? {};
  for (const k of ['workerName', 'route', 'accessTeamDomain', 'accessAud', 'secretsStoreId', 'd1DatabaseId']) {
    if (!d[k]) fail(`deploy.${k} is missing`);
    else if (PLACEHOLDER.test(String(d[k]))) fail(`deploy.${k} still has a placeholder: ${d[k]}`);
  }
  if ((cfg.providers?.dokploy?.via ?? 'vpc') === 'vpc' && cfg.providers?.dokploy && !d.dokployVpcServiceId) {
    fail('Dokploy via VPC needs deploy.dokployVpcServiceId');
  }
  // Webhooks and service tokens
  const services = Object.entries(cfg.services ?? {});
  for (const [id, perms] of services) {
    const unknown = Array.isArray(perms) ? perms.filter((p) => !['events:dokploy', 'api:read'].includes(p)) : ['(not a list)'];
    if (unknown.length) fail(`services["${id}"]: unknown permission ${unknown.join(', ')}`);
    if (!id.endsWith('.access')) warn(`services["${id}"]: an Access service token Client ID normally ends in ".access"`);
  }
  if (cfg.events?.dokploy && !services.some(([, perms]) => Array.isArray(perms) && perms.includes('events:dokploy'))) {
    fail('events.dokploy is on, but no service token has "events:dokploy" in services: every webhook would get 403');
  }
  if (cfg.events?.cloudflare) warn('events.cloudflare is on: /events/cloudflare must be the only public path override in Access');
  if (cfg.telegram && !(typeof cfg.telegram.chatId === 'string' && /^-?\d{1,20}$/.test(cfg.telegram.chatId))) {
    fail('telegram.chatId must be the numeric chat ID, in quotes: run npm run telegram:chat');
  }
  if (!d.accountId) warn('deploy.accountId missing: ops/openbao-sync.sh needs it');
  const text = read('infra.config.json');
  if (/(eyJ[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|cfast_[A-Za-z0-9]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY)/.test(text)) {
    fail('infra.config.json seems to contain a credential. Keys live in OpenBao and the Secrets Store only');
  }
}

// 2. wrangler.local.jsonc (generated)
if (!has('wrangler.local.jsonc')) {
  fail('missing wrangler.local.jsonc: run npm run config:render');
} else if (cfg) {
  let w = null;
  try {
    w = parseJsonc(read('wrangler.local.jsonc'));
  } catch (e) {
    fail(`wrangler.local.jsonc does not parse: ${e.message}`);
  }
  if (w) {
    if (statSync(join(root, 'wrangler.local.jsonc')).mtimeMs < statSync(join(root, 'infra.config.json')).mtimeMs) {
      warn('infra.config.json is newer than wrangler.local.jsonc: run npm run config:render');
    }
    const bound = new Set((w.secrets_store_secrets ?? []).map((s) => s.binding));
    const missing = Object.values(cfg.projects ?? {}).filter((p) => !bound.has(p.keyBinding));
    if (missing.length) fail(`wrangler.local.jsonc lacks bindings ${missing.map((p) => p.keyBinding).join(', ')}: run npm run config:render`);
    if (w.workers_dev !== false || w.preview_urls !== false) fail('workers_dev and preview_urls must be false (they would bypass Access)');
    for (const b of ['APPROVALS', 'RATE_LIMITER']) {
      if (!(w.durable_objects?.bindings ?? []).some((x) => x.name === b)) fail(`Durable Object binding ${b} missing`);
    }
    if (!(w.worker_loaders ?? []).some((l) => l.binding === 'LOADER')) fail('worker_loaders LOADER binding missing (sandbox)');
    if (!(w.d1_databases ?? []).some((x) => x.binding === 'DB' && x.database_id === cfg.deploy?.d1DatabaseId)) fail('D1 binding DB missing or outdated: run npm run config:render');
    for (const s of ['dokploy', 'cloudflare']) {
      if (cfg.events?.[s] && !bound.has(`EVENTS_${s.toUpperCase()}`)) fail(`wrangler.local.jsonc lacks EVENTS_${s.toUpperCase()}: run npm run config:render`);
    }
    if (cfg.telegram && !(bound.has('TELEGRAM_BOT_TOKEN') && w.triggers?.crons?.length)) fail('wrangler.local.jsonc lacks TELEGRAM_BOT_TOKEN or the cron: run npm run config:render');
    if (w.alias?.['infra-config'] !== './infra.config.json') fail('alias infra-config must point to ./infra.config.json');
    if (!missing.length) ok(`wrangler.local.jsonc: Worker "${w.name}", ${bound.size} keys`);
  }
}

// 3. Spec and policy
if (has('spec/openapi.json') && has('policy/classification.json')) {
  const bytes = statSync(join(root, 'spec/openapi.json')).size;
  if (bytes > 1_500_000) fail(`spec/openapi.json has ${bytes} bytes (max 1.5 MB): trim it in scripts/build-spec.mjs`);
  const spec = JSON.parse(read('spec/openapi.json'));
  const table = JSON.parse(read('policy/classification.json'));
  const HTTP = ['get', 'post', 'put', 'patch', 'delete'];
  const keys = Object.entries(spec.paths ?? {}).flatMap(([p, item]) => Object.keys(item).filter((m) => HTTP.includes(m)).map((m) => `${m.toUpperCase()} ${p}`));
  const keySet = new Set(keys);
  const missing = keys.filter((k) => !(k in table));
  const stale = Object.keys(table).filter((k) => !keySet.has(k));
  if (missing.length) warn(`${missing.length} operations have no class (treated as destructive): run npm run spec:classify`);
  if (stale.length) warn(`${stale.length} policy entries are not in the spec: run npm run spec:classify`);
  if (Object.keys(table).some((k) => !/^[A-Z]+ \/(dokploy|cf|hostinger|infra)\//.test(k))) fail('policy keys without provider prefix: run npm run spec:build && npm run spec:classify');
  ok(`spec: ${keys.length} operations, ${bytes} bytes`);
  if (has('spec/sources.json')) {
    const sources = JSON.parse(read('spec/sources.json'));
    if (String(sources.dokploy?.file ?? '').includes('trimmed')) {
      warn(`Dokploy spec is the bundled ${sources.dokploy.version}, not your instance's: run npm run spec:pull dokploy && npm run spec:build`);
    }
  }
} else {
  fail('missing spec/openapi.json or policy/classification.json: run npm run spec:build && npm run spec:classify');
}

// 4. Git hygiene
const gitignore = has('.gitignore') ? read('.gitignore') : '';
for (const entry of ['infra.config.json', 'wrangler.local.jsonc', 'spec/raw/', '.dev.vars']) {
  if (!gitignore.includes(entry)) fail(`.gitignore does not exclude ${entry}`);
}

const icon = { ok: 'OK  ', warn: 'WARN', fail: 'FAIL' };
for (const [level, msg] of results) console.log(`${icon[level]} ${msg}`);
const failures = results.filter(([l]) => l === 'fail').length;
console.log(failures ? `\n${failures} problem(s) to fix before deploying.` : '\nReady for: npm run typecheck && npm test && npm run deploy');
process.exit(failures ? 1 : 0);
