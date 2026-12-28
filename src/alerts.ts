// Avisos no Telegram: só saída (o bot não recebe comandos nem aprova nada).
// O evento e o aviso entram no D1 juntos; o envio é tentado na hora e, se falhar, pelo cron (até 24 h).
import { CONFIG } from './config/load';
import type { SecretBinding } from './upstream/client';

export interface AlertsEnv {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN?: SecretBinding;
}

const MAX_PER_RUN = 20;
const GIVE_UP_MS = 24 * 60 * 60 * 1000;

const PREVIOUS = `(SELECT p.estado FROM events p WHERE p.fingerprint = e.fingerprint AND p.id < e.id AND p.estado <> 'info' ORDER BY p.id DESC LIMIT 1)`;
/**
 * Decide se o evento vira mensagem. Dokploy: só mudança de estado (falhou, normalizou), com lembrete se a falha se
 * repetir depois de 6 h; avisos (reinício) e testes passam. Sucesso de rotina não avisa. Cloudflare: tudo, porque cada
 * alerta de lá foi escolhido no painel e o identificador deles pode juntar alertas diferentes.
 */
const ENQUEUE = `
  INSERT INTO avisos (event_id, proxima_em)
  SELECT e.id, e.recebido_em FROM events e
  WHERE e.dedupe_key = ? AND (
    e.fonte = 'cloudflare' OR e.tipo = 'teste' OR (e.estado = 'info' AND e.gravidade = 'aviso')
    OR (e.estado = 'resolved' AND ${PREVIOUS} = 'firing')
    OR (e.estado = 'firing' AND (${PREVIOUS} IS NOT 'firing' OR NOT EXISTS (
      SELECT 1 FROM avisos a JOIN events x ON x.id = a.event_id
      WHERE x.fingerprint = e.fingerprint AND x.id < e.id AND x.estado = 'firing'
        AND x.recebido_em > strftime('%Y-%m-%dT%H:%M:%fZ', e.recebido_em, '-6 hours'))))
  ) ON CONFLICT (event_id) DO NOTHING`;

/** Para o mesmo batch que grava o evento: ou entram os dois, ou nenhum. */
export const enqueueAlert = (db: D1Database, dedupeKey: string): D1PreparedStatement[] => (CONFIG.telegram ? [db.prepare(ENQUEUE).bind(dedupeKey)] : []);

interface AlertRow {
  fonte: string;
  projeto: string | null;
  tipo: string;
  estado: string;
  gravidade: string;
  alvo: string | null;
  titulo: string;
  texto: string;
  link: string | null;
  ocorrido_em: string;
}

const TIPOS: Record<string, string> = {
  build: 'Build',
  'database-backup': 'Backup do banco',
  'volume-backup': 'Backup do volume',
  'dokploy-backup': 'Backup do Dokploy',
  'dokploy-restart': 'Dokploy reiniciado',
  'server-threshold': 'Limite do servidor',
  teste: 'Teste do Dokploy',
};
// Texto externo numa linha só, sem caracteres invisíveis: não dá para forjar outra linha da mensagem.
const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
const horario = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Texto puro (sem parse_mode): nada do que vem de fora vira formatação. */
export function formatAlert(e: AlertRow): string {
  const status =
    e.estado === 'firing' ? '🔴 Problema' : e.estado === 'resolved' ? '🟢 Normalizou' : e.gravidade === 'aviso' ? '🟡 Aviso' : '🔵 Registro';
  const tipo = e.fonte === 'dokploy' ? TIPOS[e.tipo] : undefined;
  return [
    `${status}: ${tipo ?? clean(e.titulo)}`,
    e.projeto && `Projeto: ${e.projeto}`,
    e.alvo && `Alvo: ${clean(e.alvo)}`,
    clean(e.texto),
    `${e.fonte === 'dokploy' ? 'Dokploy' : 'Cloudflare'}, ${horario.format(new Date(e.ocorrido_em))} (Brasília)`,
    e.link,
  ]
    .filter(Boolean)
    .join('\n');
}

type Sent = { ok: true } | { ok: false; status: number; retryAfter?: number };

async function send(token: string, chatId: string, text: string): Promise<Sent> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; parameters?: { retry_after?: number } } | null;
    return res.ok && body?.ok ? { ok: true } : { ok: false, status: res.status, retryAfter: body?.parameters?.retry_after };
  } catch {
    return { ok: false, status: 0 }; // rede ou tempo esgotado; o erro não vai para o log porque a URL leva o token
  }
}

const logFailure = (motivo: string, status?: number) => console.error(JSON.stringify({ evento: 'infra-cm', falha: 'telegram', motivo, status }));

/** Envia o que está pendente. Pode rodar em paralelo: cada aviso é reservado antes do envio. */
export async function sendPending(env: AlertsEnv): Promise<void> {
  if (!CONFIG.telegram) return;
  const token = (await env.TELEGRAM_BOT_TOKEN?.get().catch(() => ''))?.trim();
  if (!token) return logFailure('token ausente');
  for (let i = 0; i < MAX_PER_RUN; i++) {
    const now = Date.now();
    // A reserva já marca a próxima tentativa (5, 10, 15… até 60 min): falhar não exige outra escrita.
    const claimed = await env.DB.prepare(
      `UPDATE avisos SET tentativas = tentativas + 1, proxima_em = strftime('%Y-%m-%dT%H:%M:%fZ', ?1, '+' || min(5 * (tentativas + 1), 60) || ' minutes')
       WHERE event_id = (SELECT a.event_id FROM avisos a JOIN events e ON e.id = a.event_id
         WHERE a.enviado_em IS NULL AND a.proxima_em <= ?1 AND e.recebido_em > ?2 ORDER BY a.event_id LIMIT 1)
         AND NOT EXISTS (SELECT 1 FROM avisos WHERE pausa_ate > ?1)
       RETURNING event_id`,
    )
      .bind(new Date(now).toISOString(), new Date(now - GIVE_UP_MS).toISOString())
      .first<{ event_id: number }>();
    if (!claimed) return;
    const event = await env.DB.prepare('SELECT * FROM events WHERE id = ?').bind(claimed.event_id).first<AlertRow>();
    if (!event) continue;
    const sent = await send(token, CONFIG.telegram.chatId, formatAlert(event));
    if (sent.ok) {
      await env.DB.prepare('UPDATE avisos SET enviado_em = ? WHERE event_id = ?').bind(new Date().toISOString(), claimed.event_id).run();
      continue;
    }
    logFailure('envio recusado', sent.status);
    if (sent.retryAfter) {
      // O limite é da conversa, não da mensagem: a pausa vale para todos os envios.
      const until = new Date(Date.now() + sent.retryAfter * 1000).toISOString();
      await env.DB.prepare('UPDATE avisos SET proxima_em = ?1, pausa_ate = ?1 WHERE event_id = ?2').bind(until, claimed.event_id).run();
    }
    // 400 pode ser só desta mensagem; o resto (token, bloqueio, limite, rede) vale para todas.
    if (sent.status !== 400) return;
  }
}
