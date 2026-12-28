// Formato único dos eventos, venham de onde vierem, e a gravação no D1.
import { enqueueAlert } from '../alerts';

export interface InfraEvent {
  fonte: 'dokploy' | 'cloudflare';
  projeto: string | null;
  tipo: string;
  /** firing: problema aberto; resolved: voltou ao normal; info: só registro. */
  estado: 'firing' | 'resolved' | 'info';
  gravidade: 'erro' | 'aviso' | 'info';
  alvo: string | null;
  /** O que identifica o problema, sem cortes. O hash disto é o fingerprint, que liga o "resolvido" ao "falhou". */
  identidade: string[];
  /** Texto externo inteiro: o corte é na gravação, para a deduplicação comparar tudo. */
  titulo: string;
  texto: string;
  link: string | null;
  /** Momento informado pela fonte; null se ela não mandou. */
  ocorridoEm: string | null;
}

export const clip = (v: string | undefined | null, max: number): string => (v ?? '').slice(0, max);

/** Só http(s), na forma normalizada (sem quebra de linha nem caractere invisível): o link vai aparecer em telas e mensagens. */
export function safeLink(v: string | undefined): string | null {
  if (!v) return null;
  try {
    const { protocol, href } = new URL(v);
    return /^https?:$/.test(protocol) && href.length <= 500 ? href : null;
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

async function sha256(parts: string[]): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Grava uma vez só: a mesma entrega repetida devolve false. Sem data da fonte não dá para saber se repetiu.
 * O texto entra na comparação: a Cloudflare usa um ID por grupo de alertas e data em segundos, então dois alertas
 * diferentes podem coincidir em todo o resto.
 */
export async function saveEvent(db: D1Database, ev: InfraEvent): Promise<boolean> {
  const now = new Date().toISOString();
  const fingerprint = await sha256([ev.fonte, ...ev.identidade]);
  const dedupeKey = await sha256([fingerprint, ev.estado, ev.ocorridoEm ?? crypto.randomUUID(), ev.titulo, ev.texto]);
  const insert = db
    .prepare(
      `INSERT INTO events (recebido_em, ocorrido_em, fonte, projeto, tipo, estado, gravidade, alvo, fingerprint, titulo, texto, link, dedupe_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING`,
    )
    .bind(
      now, ev.ocorridoEm ?? now, ev.fonte, ev.projeto, ev.tipo, ev.estado, ev.gravidade, ev.alvo, fingerprint,
      clip(ev.titulo, 200), clip(ev.texto, 500), ev.link, dedupeKey,
    );
  const [saved] = await db.batch([insert, ...enqueueAlert(db, dedupeKey)]);
  return (saved?.meta.changes ?? 0) > 0;
}
