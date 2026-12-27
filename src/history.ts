// Consulta do histórico (eventos e auditoria), a mesma para o agente (/infra/…) e para a API REST (/api/…).
import { z } from 'zod';
import { frameUntrusted, RequestError } from './upstream/client';

const isoDate = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'use uma data ISO 8601')
  .transform((v) => new Date(v).toISOString());

const common = {
  project: z.string().max(60).optional(),
  since: isoDate.optional(),
  until: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.coerce.number().int().positive().optional(),
};
const eventsQuery = z.strictObject({
  ...common,
  source: z.enum(['dokploy', 'cloudflare']).optional(),
  type: z.string().max(80).optional(),
  state: z.enum(['firing', 'resolved', 'info']).optional(),
});
const auditQuery = z.strictObject({
  ...common,
  status: z.enum(['ok', 'recusado', 'erro', 'aprovacao_pendente', 'limite']).optional(),
});

function parse<T extends z.ZodType>(schema: T, query: unknown): z.infer<T> {
  // undefined é "sem filtro", como em callUpstream.
  const given = Object.fromEntries(Object.entries(query ?? {}).filter(([, v]) => v !== undefined));
  const parsed = schema.safeParse(given);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'query'}: ${i.message}`).join('; ');
  throw new RequestError(`filtro inválido: ${issues.slice(0, 300)}`, 'filtro inválido');
}

/** Mais recentes primeiro. Nomes de coluna são fixos aqui; todo valor vai por bind. */
async function page<Row extends { id: number }>(db: D1Database, table: 'events' | 'audit', columns: string, filters: [string, unknown][], limit: number) {
  const used = filters.filter(([, v]) => v !== undefined);
  const where = used.length ? `WHERE ${used.map(([sql]) => sql).join(' AND ')}` : '';
  const { results } = await db
    .prepare(`SELECT ${columns} FROM ${table} ${where} ORDER BY id DESC LIMIT ?`)
    .bind(...used.map(([, v]) => v), limit + 1)
    .all<Row>();
  const rows = results.slice(0, limit);
  return { rows, next_cursor: results.length > limit ? (rows.at(-1)?.id ?? null) : null };
}

interface EventRow {
  id: number;
  titulo: string;
  texto: string;
  alvo: string | null;
  link: string | null;
  [column: string]: unknown;
}

export async function listEvents(db: D1Database, query: unknown) {
  const q = parse(eventsQuery, query);
  const { rows, next_cursor } = await page<EventRow>(
    db,
    'events',
    'id, recebido_em, ocorrido_em, fonte, projeto, tipo, estado, gravidade, alvo, fingerprint, titulo, texto, link',
    [
      ['projeto = ?', q.project],
      ['fonte = ?', q.source],
      ['tipo = ?', q.type],
      ['estado = ?', q.state],
      ['recebido_em >= ?', q.since],
      ['recebido_em <= ?', q.until],
      ['id < ?', q.cursor],
    ],
    q.limit,
  );
  // Tudo o que foi escrito fora (inclusive nomes de aplicação) sai na moldura, para um modelo (agente ou n8n) tratar como dado.
  const events = rows.map(({ titulo, texto, alvo, link, ...rest }) => ({
    ...rest,
    descricao: frameUntrusted([titulo, texto, alvo && `alvo: ${alvo}`, link && `link: ${link}`].filter(Boolean).join('\n')),
  }));
  return { events, next_cursor };
}

export async function listAudit(db: D1Database, query: unknown) {
  const q = parse(auditQuery, query);
  const { rows, next_cursor } = await page(
    db,
    'audit',
    'id, ts, usuario, tool, execucao, projeto, op, classe, status, motivo, ms',
    [
      ['projeto = ?', q.project],
      ['status = ?', q.status],
      ['ts >= ?', q.since],
      ['ts <= ?', q.until],
      ['id < ?', q.cursor],
    ],
    q.limit,
  );
  return { audit: rows, next_cursor };
}

/** Paths do provedor /infra (sem o prefixo). */
export async function readInfra(db: D1Database, inner: string, query: unknown) {
  if (inner === '/events') return listEvents(db, query);
  if (inner === '/audit') return listAudit(db, query);
  throw new RequestError(`path desconhecido em /infra: ${inner}. Use /infra/events ou /infra/audit`);
}
