// Migra uma instalação do dokploy-cm para o infra-cm: lê os arquivos ANTIGOS (projects.ts, api.ts e
// wrangler.jsonc) de uma pasta de backup e gera o infra.config.json. Mantém o nome do Worker, para que o
// deploy substitua o dokploy-cm no lugar (mesma rota, mesmos Durable Objects) em vez de criar um segundo.
// Nada é gravado se algum projeto não puder ser convertido: migração parcial perderia projetos em silêncio.
// Uso: node scripts/migrate-config.mjs <pasta-do-backup> [--force]   (Node 22.18+: valida com src/config/types.ts)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJsonc } from './lib/jsonc.mjs';

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

/** Se `i` abre uma string ('…', "…", `…`) ou um comentário, devolve o índice do último caractere dele; senão, `i`.
 *  Assim a contagem de chaves não confunde `description: 'App } }'` ou `// }` com o fim do objeto. */
function skipLiteral(src, i) {
  const c = src[i];
  if (c === "'" || c === '"' || c === '`') {
    let k = i + 1;
    while (k < src.length && src[k] !== c) k += src[k] === '\\' ? 2 : 1;
    return Math.min(k, src.length - 1);
  }
  if (c === '/' && src[i + 1] === '/') {
    const end = src.indexOf('\n', i);
    return end === -1 ? src.length - 1 : end;
  }
  if (c === '/' && src[i + 1] === '*') {
    const end = src.indexOf('*/', i + 2);
    return end === -1 ? src.length - 1 : end + 1;
  }
  return i;
}

/** Propriedades de primeiro nível de um objeto literal (sem as chaves de fora): `{ nome: valor }`.
 *  Só valores string são guardados; o resto vira null. Texto dentro de strings e comentários nunca é lido
 *  como propriedade (ex.: `description: "mode: 'readwrite'"` não define `mode`). Devolve null se não entender. */
function topLevelProps(body) {
  const props = {};
  let i = 0;
  while (i < body.length) {
    const c = body[i];
    if (/[\s,]/.test(c)) { i++; continue; }
    if (c === '/' && (body[i + 1] === '/' || body[i + 1] === '*')) { i = skipLiteral(body, i) + 1; continue; }
    const key = /^(?:(['"])([A-Za-z_$][\w$-]*)\1|([A-Za-z_$][\w$]*))\s*:\s*/.exec(body.slice(i));
    if (!key) return null;
    const name = key[2] ?? key[3];
    i += key[0].length;
    if (body[i] === "'" || body[i] === '"' || body[i] === '`') {
      const end = skipLiteral(body, i);
      props[name] = body.slice(i + 1, end).replace(/\\(.)/g, '$1');
      i = end + 1;
    } else {
      let depth = 0;
      for (; i < body.length; i++) {
        i = skipLiteral(body, i);
        const ch = body[i];
        if ('{[('.includes(ch)) depth++;
        else if ('}])'.includes(ch)) depth--;
        else if (ch === ',' && depth === 0) break;
      }
      props[name] = null;
    }
  }
  return props;
}

/** Entradas `nome: { ... }` do objeto PROJECTS, em qualquer ordem de propriedades. */
export function parseLegacyProjects(src) {
  const start = src.search(/PROJECTS[^=]*=\s*\{/);
  if (start === -1) throw new Error('não achei "PROJECTS = {" em projects.ts');
  let i = src.indexOf('{', start) + 1;
  const entries = [];
  const errors = [];
  while (i < src.length) {
    const head = /^\s*(?:(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*(?:['"]?([A-Za-z0-9_-]+)['"]?\s*:\s*\{|\})/.exec(src.slice(i));
    if (!head) {
      errors.push(`trecho não reconhecido perto de: ${src.slice(i, i + 60).trim()}`);
      break;
    }
    if (!head[1]) break; // fim do objeto PROJECTS
    let depth = 1;
    let j = i + head[0].length;
    const bodyStart = j;
    for (; j < src.length && depth; j++) {
      j = skipLiteral(src, j);
      if (src[j] === '{') depth++;
      else if (src[j] === '}') depth--;
    }
    const body = src.slice(bodyStart, j - 1);
    const props = topLevelProps(body);
    if (!props) {
      errors.push(`projeto "${head[1]}": propriedades não reconhecidas; converta à mão`);
      i = j;
      const c = /^\s*,/.exec(src.slice(i));
      if (c) i += c[0].length;
      continue;
    }
    const entry = { alias: head[1], keyBinding: props.keyBinding, mode: props.mode, description: props.description ?? '' };
    if (!entry.keyBinding || !['readonly', 'readwrite'].includes(entry.mode)) {
      errors.push(`projeto "${entry.alias}": keyBinding ou mode ausente/inválido`);
    } else entries.push(entry);
    i = j;
    const comma = /^\s*,/.exec(src.slice(i));
    if (comma) i += comma[0].length;
  }
  return { entries, errors };
}

/** Monta o infra.config.json a partir dos arquivos antigos. Devolve { config, errors }. */
export function buildConfig({ projectsSrc, apiSrc, wrangler }) {
  const { entries, errors } = parseLegacyProjects(projectsSrc);
  const secretNames = Object.fromEntries((wrangler.secrets_store_secrets ?? []).map((s) => [s.binding, s.secret_name]));
  const storeIds = [...new Set((wrangler.secrets_store_secrets ?? []).map((s) => s.store_id))];
  const projects = {};
  const origin = {};
  for (const e of entries) {
    const alias = `dokploy:${e.alias.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
    if (origin[alias]) {
      errors.push(`"${origin[alias]}" e "${e.alias}" viram o mesmo alias "${alias}"; renomeie um deles no projects.ts do backup`);
      continue;
    }
    origin[alias] = e.alias;
    projects[alias] = {
      keyBinding: e.keyBinding,
      ...(secretNames[e.keyBinding] && { secretName: secretNames[e.keyBinding] }),
      mode: e.mode,
      description: e.description,
    };
  }
  if (!entries.length && !errors.length) errors.push('nenhum projeto encontrado em projects.ts');

  const baseUrl = apiSrc.match(/baseUrl:\s*['"]([^'"]+)['"]/)?.[1];
  const vpc = (wrangler.vpc_services ?? []).find((v) => v.binding === 'UPSTREAM');
  const route = (wrangler.routes ?? []).map((r) => r.pattern ?? r)[0];
  const config = {
    providers: { dokploy: { baseUrl, via: vpc ? 'vpc' : 'fetch' } },
    projects,
    deploy: {
      workerName: wrangler.name,
      ...(wrangler.account_id && { accountId: wrangler.account_id }),
      route,
      accessTeamDomain: wrangler.vars?.ACCESS_TEAM_DOMAIN,
      accessAud: wrangler.vars?.ACCESS_AUD,
      secretsStoreId: storeIds[0],
      ...(vpc && { dokployVpcServiceId: vpc.service_id }),
    },
  };
  return { config, errors, storeIds };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir, flag] = process.argv.slice(2);
  if (!dir) {
    console.error('uso: node scripts/migrate-config.mjs <pasta-com-projects.ts-api.ts-wrangler.jsonc> [--force]');
    process.exit(2);
  }
  if (existsSync('infra.config.json') && flag !== '--force') fail('infra.config.json já existe; use --force para sobrescrever');
  const read = (name) => {
    const file = join(dir, name);
    if (!existsSync(file)) fail(`falta ${file}`);
    return readFileSync(file, 'utf8');
  };
  const { config, errors, storeIds } = buildConfig({
    projectsSrc: read('projects.ts'),
    apiSrc: read('api.ts'),
    wrangler: parseJsonc(read('wrangler.jsonc')),
  });

  // Mesmo esquema que o Worker aplica ao subir: se passar aqui, o Worker aceita.
  let schema;
  try {
    ({ configSchema: schema } = await import('../src/config/types.ts'));
  } catch {
    fail('não consegui carregar src/config/types.ts: use Node 22.18 ou mais novo');
  }
  const parsed = schema.safeParse(config);
  if (!parsed.success) for (const issue of parsed.error.issues) errors.push(`${issue.path.join('.') || '(raiz)'}: ${issue.message}`);
  if (errors.length) fail(`migração NÃO gravada; corrija no backup e rode de novo:\n- ${errors.join('\n- ')}`);

  writeFileSync('infra.config.json', `${JSON.stringify(config, null, 2)}\n`);
  const names = Object.keys(config.projects);
  console.log(`infra.config.json: ${names.length} projetos (${names.join(', ')})`);
  console.log(`Worker "${config.deploy.workerName}" mantido: o deploy substitui o dokploy-cm no mesmo lugar.`);
  if (!config.deploy.accountId) console.warn('atenção: o wrangler.jsonc antigo não tinha account_id; preencha deploy.accountId (o openbao-sync precisa dele)');
  if (storeIds.length > 1) console.warn(`atenção: ${storeIds.length} Secrets Stores diferentes; usei ${storeIds[0]}`);
  console.log('Próximo: crie o banco (npx wrangler d1 create infra-cm), copie o database_id para deploy.d1DatabaseId e rode npm run config:render.');
  console.log('Os projetos cf:* e hostinger:* podem entrar depois (veja infra.config.example.json).');
}
