// Escopo: o recurso que a chamada toca precisa pertencer ao projeto. Lido dos {params} do template casado.
// Dokploy: a key do projeto já é limitada pelo próprio Dokploy (v0.32), então o provedor é "keyScoped".
// Cloudflare e Hostinger: o Worker confere zone_id/account_id e virtualMachineId/domain contra o infra.config.json.
import type { Project } from '../config/types';
import type { Provider } from '../providers';
import type { OpClass } from './classify';

export function scopeError(provider: Provider, project: Project, cls: OpClass, params: Record<string, string>): string | null {
  let scoped = false;
  for (const [name, value] of Object.entries(params)) {
    if (!provider.scopeParams.includes(name)) continue;
    scoped = true;
    const allowed = name.startsWith('account_or_zone')
      ? [...(project.scope.account_id ?? []), ...(project.scope.zone_id ?? [])]
      : (project.scope[name] ?? []);
    if (!allowed.includes(value)) return `${name}=${value} está fora do escopo de "${project.alias}" (permitidos: ${allowed.join(', ') || 'nenhum'})`;
  }
  // Escrita sem nenhum parâmetro de escopo num provedor cuja key não é limitada: não há como saber o alvo.
  if (cls !== 'read' && !provider.keyScoped && !scoped) {
    return `escrita sem parâmetro de escopo (${provider.scopeParams.join(', ')}) em ${provider.label}: recusada`;
  }
  return null;
}
