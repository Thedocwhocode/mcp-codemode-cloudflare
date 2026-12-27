// Auditoria: uma linha por chamada, no Workers Logs e no D1. Só os campos desta lista, nunca argumentos nem respostas.
import { PROJECTS } from './config/load';
import { RequestError, UpstreamError } from './upstream/client';

export interface AuditEntry {
  user: string;
  tool: string;
  execute?: string;
  project?: string;
  op?: string;
  cls?: string;
  status: 'ok' | 'recusado' | 'erro' | 'aprovacao_pendente' | 'limite';
  motivo?: string;
  ms?: number;
}
export type Audit = (entry: AuditEntry) => void;

/** Resultado de uma falha para a auditoria. Erro da API vira só "upstream_<status>": o texto dela nunca vai ao log. */
export function outcome(e: unknown): { status: 'recusado' | 'erro'; motivo: string } {
  if (e instanceof UpstreamError) return { status: 'erro', motivo: `upstream_${e.status}` };
  if (e instanceof RequestError) return { status: 'recusado', motivo: e.motivo.slice(0, 200) };
  return { status: 'erro', motivo: 'falha' };
}

// Numa recusa, projeto e operação ainda são texto do modelo e podem trazer argumentos: só passa o que tem forma conhecida.
const knownProject = (v: unknown) => (v === undefined || v === null ? undefined : typeof v === 'string' && Object.hasOwn(PROJECTS, v) ? v : 'desconhecido');

/** "GET /dokploy/a.b?token=x" → "GET /dokploy/a.b…": método conhecido e o path até o primeiro caractere que um path não tem. */
function safeOp(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  const m = /^((?:GET|POST|PUT|PATCH|DELETE) \/[A-Za-z0-9._~/-]+)(.?)/s.exec(v);
  return m?.[1] ? `${m[1].slice(0, 200)}${m[2] ? '…' : ''}` : 'inválida';
}

/**
 * Grava no log na hora e no D1 em segundo plano. Se o D1 falhar, a operação segue e o log guarda o registro:
 * banco fora do ar não pode impedir o conserto de um incidente.
 */
export function auditor(db: D1Database, waitUntil: (p: Promise<unknown>) => void): Audit {
  return (entry) => {
    const row = {
      ts: new Date().toISOString(),
      user: entry.user,
      tool: entry.tool,
      execute: entry.execute,
      project: knownProject(entry.project),
      op: safeOp(entry.op),
      cls: entry.cls,
      status: entry.status,
      motivo: entry.motivo,
      ms: entry.ms,
    };
    console.log(JSON.stringify({ audit: 'infra-cm', ...row }));
    const save = async () => {
      try {
        await db
          .prepare('INSERT INTO audit (ts, usuario, tool, execucao, projeto, op, classe, status, motivo, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(row.ts, row.user, row.tool, row.execute ?? null, row.project ?? null, row.op ?? null, row.cls ?? null, row.status, row.motivo ?? null, row.ms ?? null)
          .run();
      } catch {
        console.error(JSON.stringify({ audit: 'infra-cm', falha: 'd1', ts: row.ts }));
      }
    };
    waitUntil(save());
  };
}
