// Escopo: o recurso que a chamada toca precisa pertencer ao projeto. Lido dos {params} do template casado.
// Dokploy: a key do projeto já é limitada pelo próprio Dokploy (v0.32), então o provedor é "keyScoped".
// Cloudflare e Hostinger: o Worker confere zone_id/account_id e virtualMachineId/domain contra o infra.config.json.
import type { Project } from '../config/types';
import type { Provider } from '../providers';
import type { OpClass } from './classify';

// Rotas da Cloudflare como /{account_or_zone}/{account_or_zone_id}/access/apps: o primeiro parâmetro é um
// seletor ("accounts" ou "zones"), não um ID; ele diz contra qual lista o segundo é conferido.
// Comparação explícita (e não `in`/índice num objeto): "constructor" ou "__proto__" não podem passar por seletor.
const selectorList = (v: string | undefined): 'account_id' | 'zone_id' | null =>
  v === 'accounts' ? 'account_id' : v === 'zones' ? 'zone_id' : null;

export function scopeError(provider: Provider, project: Project, cls: OpClass, params: Record<string, string>): string | null {
  let scoped = false;
  for (const [name, value] of Object.entries(params)) {
    if (!provider.scopeParams.includes(name)) continue;
    let list: string;
    if (name === 'account_or_zone') {
      if (!selectorList(value)) return `account_or_zone=${value} inválido (use "accounts" ou "zones")`;
      continue; // o seletor em si não é recurso; o ID que vem com ele é conferido abaixo
    } else if (name === 'account_or_zone_id') {
      const list_ = selectorList(params.account_or_zone);
      if (!list_) return `account_or_zone_id sem seletor válido ("accounts" ou "zones")`;
      list = list_;
    } else list = name;
    scoped = true;
    const allowed = project.scope[list] ?? [];
    if (!allowed.includes(value)) return `${list}=${value} está fora do escopo de "${project.alias}" (permitidos: ${allowed.join(', ') || 'nenhum'})`;
  }
  // Escrita sem nenhum parâmetro de escopo num provedor cuja key não é limitada: não há como saber o alvo.
  if (cls !== 'read' && !provider.keyScoped && !scoped) {
    return `escrita sem parâmetro de escopo (${provider.scopeParams.join(', ')}) em ${provider.label}: recusada`;
  }
  return null;
}
