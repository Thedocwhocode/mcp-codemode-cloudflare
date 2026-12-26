import { describe, expect, it } from 'vitest';
import { classifyOperation } from '../scripts/policy-rules.mjs';
import { classify, compilePolicy, decide } from '../src/policy/classify';

describe('classify', () => {
  it.each([
    ['GET', '/dokploy/project.all', 'read'],
    ['POST', '/dokploy/application.deploy', 'write'],
    ['POST', '/dokploy/application.delete', 'destructive'],
    ['POST', '/dokploy/application.stop', 'destructive'],
    ['POST', '/dokploy/application.saveEnvironment', 'destructive'],
    ['POST', '/dokploy/schedule.runManually', 'destructive'],
    ['POST', '/dokploy/settings.cleanAll', 'destructive'],
    ['POST', '/dokploy/user.createApiKey', 'destructive'],
    ['GET', '/dokploy/docker.readContainerFile', 'destructive'],
  ])('%s %s → %s', (method, path, cls) => expect(classify(method, path)).toBe(cls));

  it('fora da tabela é destructive', () => expect(classify('GET', '/dokploy/inventado.qualquer')).toBe('destructive'));
  it('método trocado é destructive', () => {
    expect(classify('POST', '/dokploy/project.all')).toBe('destructive');
    expect(classify('GET', '/dokploy/application.deploy')).toBe('destructive');
  });
});

describe('decide', () => {
  it('readonly só lê', () => {
    expect(decide('readonly', 'read')).toBe('allow');
    expect(decide('readonly', 'write')).toBe('deny');
    expect(decide('readonly', 'destructive')).toBe('deny');
  });
  it('readwrite escreve e pede aprovação para destrutiva', () => {
    expect(decide('readwrite', 'write')).toBe('allow');
    expect(decide('readwrite', 'destructive')).toBe('approval');
  });
  it('billable nunca passa, em nenhum modo', () => {
    expect(decide('readwrite', 'billable')).toBe('deny');
    expect(decide('readonly', 'billable')).toBe('deny');
  });
});

describe('compilePolicy (REST)', () => {
  const restMatch = compilePolicy({
    'GET /apps': 'read',
    'POST /apps': 'write',
    'GET /apps/search': 'read',
    'GET /apps/{id}': 'read',
    'PATCH /apps/{id}': 'write',
    'DELETE /apps/{id}': 'destructive',
    'POST /apps/{id}/deploy': 'write',
    'POST /apps/{id}/{action}': 'destructive',
    'POST /apps/{id}/sneaky': 'read',
  });
  const rest = (m: string, p: string) => restMatch(m, p).cls;

  it.each([
    ['GET', '/apps', 'read'],
    ['POST', '/apps', 'write'],
    ['GET', '/apps/42', 'read'],
    ['PATCH', '/apps/42', 'write'],
    ['DELETE', '/apps/42', 'destructive'],
    ['POST', '/apps/42/deploy', 'write'],
    ['POST', '/apps/42/restart', 'destructive'],
    ['get', '/apps/42', 'read'],
  ])('%s %s → %s', (method, path, cls) => expect(rest(method, path)).toBe(cls));

  it('literal vence template', () => {
    expect(rest('GET', '/apps/search')).toBe('read');
    expect(rest('DELETE', '/apps/search')).toBe('destructive');
  });
  it('método sem entrada para o path é destructive', () => expect(rest('PUT', '/apps/42')).toBe('destructive'));
  it('{param} casa um segmento só', () => {
    expect(rest('GET', '/apps/42/extra')).toBe('destructive');
    expect(rest('GET', '/apps/')).toBe('destructive');
  });
  it('"read" fora de GET/HEAD vira destructive', () => expect(rest('POST', '/apps/42/sneaky')).toBe('destructive'));
  it('template mais específico vence o genérico', () => {
    const t = compilePolicy({ 'GET /apps/{id}/{section}': 'read', 'GET /apps/{id}/keys': 'destructive' });
    expect(t('GET', '/apps/42/keys').cls).toBe('destructive');
    expect(t('GET', '/apps/42/logs')).toEqual({ cls: 'read', template: '/apps/{id}/{section}', params: { id: '42', section: 'logs' } });
  });
  it('empate entre templates fica com a classe mais restritiva', () => {
    const t = compilePolicy({ 'GET /apps/{id}/keys': 'destructive', 'GET /{kind}/42/keys': 'read' });
    expect(t('GET', '/apps/42/keys').cls).toBe('destructive');
    const u = compilePolicy({ 'GET /{kind}/42/keys': 'read', 'GET /apps/{id}/keys': 'write' });
    expect(u('GET', '/apps/42/keys').cls).toBe('write');
  });
  it('chave fora do formato "MÉTODO /path" quebra no carregamento', () => {
    expect(() => compilePolicy({ '/apps': 'read' })).toThrow(/chave de política inválida/);
  });
});

describe('regras do gerador (scripts/policy-rules.mjs)', () => {
  it.each([
    ['/apps', 'get', 'read'],
    ['/apps/{id}', 'head', 'read'],
    ['/apps', 'post', 'write'],
    ['/apps/{id}', 'put', 'write'],
    ['/apps/{id}', 'delete', 'destructive'],
    ['/apps/{id}/cancel', 'post', 'destructive'],
    ['/subscriptions/{id}', 'patch', 'destructive'],
    ['/orgs/{org}/members', 'post', 'destructive'],
    ['/projects/{id}/api-keys', 'post', 'destructive'],
    ['/projects/{id}/secrets', 'get', 'destructive'],
    ['/apps/{id}/env', 'get', 'destructive'],
    ['/dokploy/application.deploy', 'post', 'write'],
    ['/dokploy/application.delete', 'post', 'destructive'],
    ['/dokploy/docker.readContainerFile', 'get', 'destructive'],
  ])('%s %s → %s', (path, method, cls) => expect(classifyOperation(path, method)).toBe(cls));
});
