// Auditoria: uma linha por chamada, no Workers Logs e no D1. Só os campos desta lista, nunca argumentos nem respostas.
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
  if (e instanceof RequestError) return { status: 'recusado', motivo: e.message.slice(0, 200) };
  return { status: 'erro', motivo: 'falha' };
}

// Numa recusa, projeto e path ainda são texto do modelo: sem query string (é argumento) e com tamanho limitado.
const clean = (v: unknown, max: number) => (v === undefined || v === null ? undefined : String(v).replace(/\?[^\s"]*/g, '?…').slice(0, max));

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
      project: clean(entry.project, 60),
      op: clean(entry.op, 200),
      cls: entry.cls,
      status: entry.status,
      motivo: clean(entry.motivo, 200),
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
