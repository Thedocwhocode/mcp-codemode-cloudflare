// @ts-expect-error sem @types/node (os tipos do projeto são os do Workers)
import { spawnSync } from 'node:child_process';
// @ts-expect-error sem @types/node (os tipos do projeto são os do Workers)
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
// @ts-expect-error sem @types/node (os tipos do projeto são os do Workers)
import { tmpdir } from 'node:os';
// @ts-expect-error sem @types/node (os tipos do projeto são os do Workers)
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error módulo .mjs sem tipos
import { parseJsonc } from '../scripts/lib/jsonc.mjs';
// @ts-expect-error módulo .mjs sem tipos
import { buildConfig } from '../scripts/migrate-config.mjs';
import { configSchema } from '../src/config/types';

const wrangler = {
  name: 'dokploy-cm',
  account_id: 'acc123',
  routes: [{ pattern: 'mcp.exemplo.com', custom_domain: true }],
  vars: { ACCESS_TEAM_DOMAIN: 'time.cloudflareaccess.com', ACCESS_AUD: 'aud' },
  secrets_store_secrets: [
    { binding: 'KEY_APP', store_id: 'st1', secret_name: 'api_key_app' },
    { binding: 'KEY_LEITURA', store_id: 'st1', secret_name: 'api_key_leitura' },
  ],
  vpc_services: [{ binding: 'UPSTREAM', service_id: 'vpc1' }],
};
const apiSrc = "export const API = { baseUrl: 'http://127.0.0.1/api' }";

describe('parseJsonc', () => {
  it('tira comentários e vírgulas finais, mas não dentro de strings', () => {
    expect(parseJsonc('{"vars":{"NOTE":"a,}","u":"http://x//y"},// c\n "l":[1,2,],/* b */}')).toEqual({
      vars: { NOTE: 'a,}', u: 'http://x//y' },
      l: [1, 2],
    });
  });
});

describe('esquema da configuração', () => {
  const project = (keyBinding: string) => ({ providers: { dokploy: { baseUrl: 'http://127.0.0.1/api' } }, projects: { 'dokploy:app': { keyBinding, mode: 'readonly' } } });
  it('webhooks e service tokens começam desligados', () => {
    expect(configSchema.parse(project('KEY_APP'))).toMatchObject({ events: { dokploy: false, cloudflare: false }, services: {} });
  });
  it('keyBinding não pode tomar o lugar de um binding do Worker', () => {
    for (const b of ['DB', 'EVENTS_CLOUDFLARE', 'ACCESS_AUD', 'TELEGRAM_BOT_TOKEN']) expect(configSchema.safeParse(project(b)).success).toBe(false);
  });
  it('secretName não pode ser um segredo do próprio infra-cm', () => {
    const cfg = (secretName: string) => ({ providers: { cf: {} }, projects: { 'cf:a': { keyBinding: 'KEY_A', secretName, mode: 'readonly' } } });
    expect(configSchema.safeParse(cfg('telegram')).success).toBe(true);
    for (const s of ['telegram_bot_token', 'events_dokploy', 'cf_secrets_store_write']) expect(configSchema.safeParse(cfg(s)).success).toBe(false);
  });
  it('permissão desconhecida e alias "infra:" são recusados', () => {
    expect(configSchema.safeParse({ ...project('KEY_APP'), services: { 'x.access': ['approve'] } }).success).toBe(false);
    expect(configSchema.safeParse({ ...project('KEY_APP'), projects: { 'infra:x': { keyBinding: 'KEY_A', mode: 'readonly' } } }).success).toBe(false);
  });
});

describe('migração do dokploy-cm', () => {
  it('texto dentro de strings e comentários não vira propriedade (o modo não sobe para readwrite)', () => {
    const projectsSrc = `export const PROJECTS: Record<string, Project> = {
      app: {
        description: "mode: 'readwrite', keyBinding: 'KEY_X'",
        // mode: 'readwrite'
        /* keyBinding: 'KEY_Y' */
        keyBinding: 'KEY_APP',
        mode: 'readonly',
      },
    };`;
    const { config, errors } = buildConfig({ projectsSrc, apiSrc, wrangler });
    expect(errors).toEqual([]);
    expect(config.projects['dokploy:app']).toMatchObject({ keyBinding: 'KEY_APP', mode: 'readonly', description: "mode: 'readwrite', keyBinding: 'KEY_X'" });
  });

  it('sem mode de primeiro nível, a entrada vira erro (não herda o mode de dentro de uma string)', () => {
    const projectsSrc = `export const PROJECTS: Record<string, Project> = {
      app: { keyBinding: 'KEY_APP', description: "mode: 'readwrite'" },
    };`;
    const { errors } = buildConfig({ projectsSrc, apiSrc, wrangler });
    expect(errors.join('\n')).toMatch(/projeto "app": keyBinding ou mode/);
  });

  it('chaves dentro de strings e comentários não fecham o objeto antes da hora', () => {
    const projectsSrc = `export const PROJECTS: Record<string, Project> = {
      app: { keyBinding: 'KEY_APP', mode: 'readwrite', description: 'App } }' },
      // } comentário com chave
      /* { outro comentário } */
      leitura: { keyBinding: "KEY_LEITURA", mode: 'readonly', description: "x { \\" }", nota: \`a } b\` },
    };`;
    const { config, errors } = buildConfig({ projectsSrc, apiSrc, wrangler });
    expect(errors).toEqual([]);
    expect(Object.keys(config.projects)).toEqual(['dokploy:app', 'dokploy:leitura']);
    expect(config.projects['dokploy:app'].description).toBe('App } }');
  });

  it('lê projetos em qualquer ordem de propriedades e leva o account_id', () => {
    const projectsSrc = `export const PROJECTS: Record<string, Project> = {
      app: { mode: 'readwrite', keyBinding: 'KEY_APP', description: 'App' },
      // comentário no meio
      'leitura': { keyBinding: "KEY_LEITURA", description: 'Só leitura', mode: 'readonly' },
    };`;
    const { config, errors } = buildConfig({ projectsSrc, apiSrc, wrangler });
    expect(errors).toEqual([]);
    expect(config.projects).toEqual({
      'dokploy:app': { keyBinding: 'KEY_APP', secretName: 'api_key_app', mode: 'readwrite', description: 'App' },
      'dokploy:leitura': { keyBinding: 'KEY_LEITURA', secretName: 'api_key_leitura', mode: 'readonly', description: 'Só leitura' },
    });
    expect(config.deploy).toMatchObject({ workerName: 'dokploy-cm', accountId: 'acc123', dokployVpcServiceId: 'vpc1' });
    expect(configSchema.safeParse(config).success).toBe(true);
  });

  it('colisão de nomes e projeto incompleto viram erro (nada é descartado em silêncio)', () => {
    const projectsSrc = `export const PROJECTS = {
      foo_bar: { keyBinding: 'KEY_A', mode: 'readwrite', description: '' },
      'foo-bar': { keyBinding: 'KEY_B', mode: 'readonly', description: '' },
      quebrado: { keyBinding: 'KEY_C', description: 'sem modo' },
    };`;
    const { errors } = buildConfig({ projectsSrc, apiSrc, wrangler });
    expect(errors.join('\n')).toMatch(/"foo_bar" e "foo-bar" viram o mesmo alias/);
    expect(errors.join('\n')).toMatch(/"quebrado": keyBinding ou mode/);
  });

  it('nome longo demais é pego pelo mesmo esquema do Worker', () => {
    const projectsSrc = `export const PROJECTS = { ${'a'.repeat(42)}: { keyBinding: 'KEY_APP', mode: 'readonly', description: '' } };`;
    const { config } = buildConfig({ projectsSrc, apiSrc, wrangler });
    expect(configSchema.safeParse(config).success).toBe(false);
  });
});

describe('scripts de deploy', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'infra-cm-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // Checkout de mentira: o render e o wrangler só anotam como foram chamados.
  function deploy(args: string[], failOn = '', listed = '✅ No migrations to apply!') {
    const log = join(dir, 'log');
    const fake = (name: string) => `
      const { appendFileSync } = await import('node:fs');
      const call = ['${name}', ...process.argv.slice(2)].join(' ');
      appendFileSync(${JSON.stringify(log)}, call + '\\n');
      if (call.includes('migrations list')) console.log(${JSON.stringify(listed)});
      process.exit(${JSON.stringify(failOn)} && call.startsWith(${JSON.stringify(failOn)}) ? 3 : 0);`;
    mkdirSync(join(dir, 'scripts'));
    mkdirSync(join(dir, 'node_modules/wrangler/bin'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'node_modules/wrangler/package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'scripts/render-wrangler.mjs'), fake('render'));
    writeFileSync(join(dir, 'node_modules/wrangler/bin/wrangler.js'), fake('wrangler'));
    copyFileSync('scripts/deploy.mjs', join(dir, 'scripts/deploy.mjs'));
    const { status } = spawnSync(process.execPath, ['scripts/deploy.mjs', ...args], { cwd: dir });
    return { status, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] };
  }
  const MIGRATE = 'wrangler d1 migrations apply DB --remote -c wrangler.local.jsonc';
  const LIST = 'wrangler d1 migrations list DB --remote -c wrangler.local.jsonc';
  const PUBLISH = 'wrangler deploy -c wrangler.local.jsonc';

  it('deploy: render, migrações e só então a publicação', () => {
    expect(deploy(['--minify'])).toEqual({ status: 0, calls: ['render', MIGRATE, LIST, `${PUBLISH} --minify`] });
  });
  it('--dry-run não toca o banco remoto', () => {
    expect(deploy(['--dry-run'])).toEqual({ status: 0, calls: ['render', `${PUBLISH} --dry-run`] });
  });
  it('outra grafia de dry-run é recusada antes de qualquer passo', () => {
    for (const arg of ['--dryRun', '--no-dry-run', '--dry-run=true', '--dry-run=false']) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir);
      expect(deploy([arg])).toEqual({ status: 1, calls: [] });
    }
  });
  it('migração que falha impede a publicação e devolve o código do erro', () => {
    expect(deploy([], 'wrangler d1')).toEqual({ status: 3, calls: ['render', MIGRATE] });
  });
  it('migração recusada na pergunta do wrangler (que sai com 0) impede a publicação', () => {
    expect(deploy([], '', 'Migrations to be applied:\n0001_init.sql')).toEqual({ status: 1, calls: ['render', MIGRATE, LIST] });
  });
  it('npm run deploy usa o script', () => {
    expect(JSON.parse(readFileSync('package.json', 'utf8')).scripts.deploy).toBe('node scripts/deploy.mjs');
  });

  it('render: Telegram ligado traz o segredo e o cron; desligado, apaga o cron', () => {
    const render = (extra: object) => {
      const deploy = { workerName: 'w', route: 'mcp.x.com', accessTeamDomain: 't', accessAud: 'a', secretsStoreId: 's', d1DatabaseId: 'd' };
      const cfg = { providers: { cf: {} }, projects: { 'cf:conta': { keyBinding: 'KEY_CF', mode: 'readonly' } }, deploy, ...extra };
      writeFileSync(join(dir, 'infra.config.json'), JSON.stringify(cfg));
      copyFileSync('wrangler.jsonc', join(dir, 'wrangler.jsonc'));
      const { status } = spawnSync(process.execPath, [realpathSync('scripts/render-wrangler.mjs')], { cwd: dir });
      if (status !== 0) return status;
      const out = parseJsonc(readFileSync(join(dir, 'wrangler.local.jsonc'), 'utf8'));
      return { crons: out.triggers.crons, secrets: out.secrets_store_secrets.map((s: { secret_name: string }) => s.secret_name) };
    };
    expect(render({})).toEqual({ crons: [], secrets: ['key_cf'] });
    expect(render({ telegram: { chatId: '-100123' } })).toEqual({ crons: ['*/5 * * * *'], secrets: ['key_cf', 'telegram_bot_token'] });
    for (const chatId of [123, '@canal', '']) expect(render({ telegram: { chatId } })).toBe(1);
  });
  it('check-config: permissões null viram diagnóstico, não exceção', () => {
    writeFileSync(join(dir, 'infra.config.json'), JSON.stringify({ events: { dokploy: true }, services: { 'x.access': null }, projects: {}, deploy: {} }));
    const out = spawnSync(process.execPath, ['skills/codemode-mcp-deploy/scripts/check-config.mjs', dir], { encoding: 'utf8' });
    expect(out.status).toBe(1);
    expect(out.stdout).toMatch(/services\["x\.access"\]: unknown permission \(not a list\)/);
    expect(out.stdout).toMatch(/no service token has "events:dokploy"/);
  });
});
