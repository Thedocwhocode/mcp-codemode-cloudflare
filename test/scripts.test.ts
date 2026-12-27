import { describe, expect, it } from 'vitest';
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
    for (const b of ['DB', 'EVENTS_CLOUDFLARE', 'ACCESS_AUD']) expect(configSchema.safeParse(project(b)).success).toBe(false);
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
