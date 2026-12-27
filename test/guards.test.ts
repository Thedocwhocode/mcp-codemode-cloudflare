import { describe, expect, it } from 'vitest';
import { PROJECTS } from '../src/config/load';
import { denyReason } from '../src/policy/deny';
import { scopeError } from '../src/policy/scope';
import { PROVIDERS } from '../src/providers';

const cf = PROJECTS['cf:conta']!;
const hostinger = PROJECTS['hostinger:vps']!;
const dokploy = PROJECTS['dokploy:exemplo']!;

describe('escopo', () => {
  it('Cloudflare: zona do projeto passa, zona alheia é recusada', () => {
    expect(scopeError(PROVIDERS.cf, cf, 'read', { zone_id: 'zone1' })).toBeNull();
    expect(scopeError(PROVIDERS.cf, cf, 'read', { zone_id: 'outra' })).toMatch(/zone_id=outra está fora do escopo de "cf:conta"/);
  });
  it('Cloudflare: o seletor account_or_zone escolhe a lista; o ID é conferido nela', () => {
    expect(scopeError(PROVIDERS.cf, cf, 'read', { account_or_zone: 'accounts', account_or_zone_id: 'acc1' })).toBeNull();
    expect(scopeError(PROVIDERS.cf, cf, 'read', { account_or_zone: 'zones', account_or_zone_id: 'zone1' })).toBeNull();
    expect(scopeError(PROVIDERS.cf, cf, 'read', { account_or_zone: 'zones', account_or_zone_id: 'zone9' })).toMatch(/zone_id=zone9 está fora/);
    // ID de conta usado como zona (e vice-versa) não passa
    expect(scopeError(PROVIDERS.cf, cf, 'read', { account_or_zone: 'zones', account_or_zone_id: 'acc1' })).toMatch(/fora do escopo/);
    expect(scopeError(PROVIDERS.cf, cf, 'read', { account_or_zone: 'accounts', account_or_zone_id: 'zone1' })).toMatch(/fora do escopo/);
    expect(scopeError(PROVIDERS.cf, cf, 'read', { account_or_zone: 'users', account_or_zone_id: 'acc1' })).toMatch(/inválido/);
    expect(scopeError(PROVIDERS.cf, cf, 'read', { account_or_zone_id: 'acc1' })).toMatch(/sem seletor/);
    // propriedades herdadas de Object não podem passar por seletor
    for (const sel of ['constructor', '__proto__', 'toString']) {
      expect(scopeError(PROVIDERS.cf, cf, 'read', { account_or_zone: sel })).toMatch(/inválido/);
      expect(scopeError(PROVIDERS.cf, cf, 'read', { account_or_zone: sel, account_or_zone_id: 'acc1' })).toMatch(/inválido/);
    }
  });
  it('Hostinger: VM e domínio conferidos', () => {
    expect(scopeError(PROVIDERS.hostinger, hostinger, 'destructive', { virtualMachineId: '101' })).toBeNull();
    expect(scopeError(PROVIDERS.hostinger, hostinger, 'destructive', { virtualMachineId: '999' })).toMatch(/fora do escopo/);
    expect(scopeError(PROVIDERS.hostinger, hostinger, 'write', { domain: 'exemplo.com' })).toBeNull();
  });
  it('escrita sem parâmetro de escopo é recusada; leitura de lista passa', () => {
    expect(scopeError(PROVIDERS.hostinger, hostinger, 'destructive', { firewallId: '5' })).toMatch(/escrita sem parâmetro de escopo/);
    expect(scopeError(PROVIDERS.hostinger, hostinger, 'read', {})).toBeNull();
  });
  it('Dokploy: a key do projeto já tem escopo no próprio Dokploy', () => {
    expect(scopeError(PROVIDERS.dokploy, dokploy, 'destructive', {})).toBeNull();
  });
});

describe('recusas fixas', () => {
  it.each([
    ['POST', '/hostinger/api/vps/v1/virtual-machines', /cobrança/],
    ['POST', '/hostinger/api/vps/v1/virtual-machines/101/recreate', /reinstalação/],
    ['PUT', '/hostinger/api/vps/v1/virtual-machines/101/root-password', /credencial/],
    ['GET', '/hostinger/api/billing/v1/orders', /fora de VPS\/DNS/],
    ['GET', '/cf/accounts/acc1/cfd_tunnel/t1/token', /credencial/],
    ['PUT', '/cf/accounts/acc1/workers/scripts/w/secrets', /segredos/],
    ['POST', '/cf/user/tokens', /tokens/],
    ['DELETE', '/cf/zones/zone1', /remoção/],
    ['POST', '/cf/zones', /cobrança/],
    ['POST', '/cf/graphql', /GraphQL/],
    ['POST', '/cf/accounts/acc1/cfd_tunnel/t1/management', /gestão do Tunnel/],
    ['DELETE', '/cf/accounts/acc1', /conta/],
  ])('%s %s', (method, path, motivo) => expect(denyReason(method, path)).toMatch(motivo));

  it.each([
    ['GET', '/cf/user/tokens/verify'],
    ['GET', '/cf/zones/zone1'],
    ['POST', '/hostinger/api/vps/v1/virtual-machines/101/restart'],
    ['GET', '/hostinger/api/vps/v2/virtual-machines/101/metrics'],
    ['POST', '/dokploy/application.deploy'],
    ['DELETE', '/cf/accounts/acc1/access/apps/app1'],
    ['DELETE', '/cf/accounts/acc1/cfd_tunnel/t1'],
  ])('não recusa %s %s', (method, path) => expect(denyReason(method, path)).toBeNull());
});
