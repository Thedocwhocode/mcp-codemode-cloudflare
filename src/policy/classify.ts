import table from '../../policy/classification.json';
import type { Mode } from '../config/types';

export type OpClass = 'read' | 'write' | 'destructive' | 'billable';
export type PolicyTable = Readonly<Record<string, OpClass>>;
export interface PolicyMatch {
  cls: OpClass;
  /** Template casado ("/cf/zones/{zone_id}"), ou null se a operação não está na tabela. */
  template: string | null;
  /** Valores dos {params} do template: { zone_id: "abc" }. */
  params: Record<string, string>;
}

// Chave da tabela: "MÉTODO /path", com parâmetros de path como no OpenAPI ("GET /cf/zones/{zone_id}").
const esc = (s: string) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
const severity: Record<OpClass, number> = { read: 0, write: 1, destructive: 2, billable: 3 };

interface Route {
  method: string;
  cls: OpClass;
  template: string;
  names: string[];
  re: RegExp;
}

export function compilePolicy(policy: PolicyTable): (method: string, path: string) => PolicyMatch {
  const routes: Route[] = [];
  for (const [key, cls] of Object.entries(policy)) {
    const m = key.match(/^([A-Z]+) (\/\S*)$/);
    const method = m?.[1];
    const template = m?.[2];
    if (!method || !template) throw new Error(`chave de política inválida: ${JSON.stringify(key)} (esperado "MÉTODO /path")`);
    const names = [...template.matchAll(/\{([^/}]+)\}/g)].map((x) => x[1] as string);
    routes.push({
      method,
      // "read" passa até em projeto readonly: só vale para GET/HEAD, mesmo que a tabela diga outra coisa.
      cls: cls === 'read' && method !== 'GET' && method !== 'HEAD' ? 'destructive' : cls,
      template,
      names,
      // Um {param} casa um segmento inteiro, nunca "/" (o validatePath já recusa "..", "//" e "%2f").
      re: new RegExp(`^${esc(template).replace(/\{[^/}]+\}/g, '([^/]+)')}$`),
    });
  }
  // Mais específico vence: menos {params} ("/apps/search" antes de "/apps/{id}").
  // Empate entre templates diferentes que casam o mesmo path: vence a classe mais restritiva (fail-closed).
  return (method, path) => {
    const m = method.toUpperCase();
    const hits = routes.filter((r) => r.method === m && r.re.test(path));
    if (hits.length === 0) return { cls: 'destructive', template: null, params: {} }; // fora da tabela = destructive
    const fewest = Math.min(...hits.map((r) => r.names.length));
    const best = hits
      .filter((r) => r.names.length === fewest)
      .reduce((worst, r) => (severity[r.cls] > severity[worst.cls] ? r : worst));
    const values = path.match(best.re)?.slice(1) ?? [];
    const params = Object.fromEntries(best.names.map((n, i) => [n, decodeURIComponent(values[i] ?? '')]));
    return { cls: best.cls, template: best.template, params };
  };
}

export const matchPolicy = compilePolicy(table as PolicyTable);
export const classify = (method: string, path: string): OpClass => matchPolicy(method, path).cls;

export type Decision = 'allow' | 'approval' | 'deny';

// readonly: só leitura. readwrite: leitura e escrita; destrutiva sempre passa por aprovação. billable: nunca.
export function decide(mode: Mode, cls: OpClass): Decision {
  if (cls === 'billable') return 'deny';
  if (cls === 'read') return 'allow';
  if (mode !== 'readwrite') return 'deny';
  return cls === 'write' ? 'allow' : 'approval';
}
