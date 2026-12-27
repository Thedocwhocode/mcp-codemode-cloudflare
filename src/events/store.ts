// Formato único dos eventos, venham de onde vierem, e a gravação no D1.
export interface InfraEvent {
  fonte: 'dokploy' | 'cloudflare';
  projeto: string | null;
  tipo: string;
  /** firing: problema aberto; resolved: voltou ao normal; info: só registro. */
  estado: 'firing' | 'resolved' | 'info';
  gravidade: 'erro' | 'aviso' | 'info';
  alvo: string | null;
  /** Mesmo problema, mesmo fingerprint: é o que liga o "resolvido" ao "falhou". */
  fingerprint: string;
  titulo: string;
  texto: string;
  link: string | null;
  /** Momento informado pela fonte; null se ela não mandou. */
  ocorridoEm: string | null;
}

export const clip = (v: string | undefined | null, max: number): string => (v ?? '').slice(0, max);

/** Só http(s): o link vai aparecer em telas e mensagens. */
export function safeLink(v: string | undefined): string | null {
  if (!v || v.length > 500) return null;
  try {
    return /^https?:$/.test(new URL(v).protocol) ? v : null;
  } catch {
    return null;
  }
}

/** ISO UTC, ou null se a data faltar ou não for uma data. */
export function isoOrNull(v: string | number | undefined): string | null {
  if (v === undefined) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Grava uma vez só: a mesma entrega repetida devolve false. Sem data da fonte não dá para saber se repetiu. */
export async function saveEvent(db: D1Database, ev: InfraEvent): Promise<boolean> {
  const now = new Date().toISOString();
  const identity = JSON.stringify([ev.fonte, ev.fingerprint, ev.estado, ev.ocorridoEm ?? crypto.randomUUID()]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  const dedupeKey = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const { meta } = await db
    .prepare(
      `INSERT INTO events (recebido_em, ocorrido_em, fonte, projeto, tipo, estado, gravidade, alvo, fingerprint, titulo, texto, link, dedupe_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING`,
    )
    .bind(now, ev.ocorridoEm ?? now, ev.fonte, ev.projeto, ev.tipo, ev.estado, ev.gravidade, ev.alvo, ev.fingerprint, ev.titulo, ev.texto, ev.link, dedupeKey)
    .run();
  return meta.changes > 0;
}
