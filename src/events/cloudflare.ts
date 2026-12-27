// Webhook genérico do Cloudflare Notifications → InfraEvent.
// Esquema: developers.cloudflare.com/notifications/reference/webhook-payload-schema (account_id, policy_id e
// alert_type podem faltar). "data" muda por tipo de alerta e não é gravado.
import { z } from 'zod';
import { PROJECTS } from '../config/load';
import { isoOrNull, type InfraEvent } from './store';

const str = z.string().optional().catch(undefined);
const payloadSchema = z.object({
  text: z.string().min(1), // o teste do painel pode trazer só o texto
  name: str,
  ts: z.number().optional().catch(undefined),
  account_id: str,
  policy_id: str,
  policy_name: str,
  alert_type: str,
  alert_correlation_id: str,
  alert_event: str,
});

/** Conta → alias, só quando exatamente um projeto cf tem essa conta no escopo (senão seria um chute). */
function cfAlias(accountId: string | undefined): string | null {
  if (!accountId) return null;
  const hits = Object.values(PROJECTS).filter((p) => p.provider === 'cf' && p.scope.account_id?.includes(accountId));
  return hits.length === 1 ? (hits[0]?.alias ?? null) : null;
}

export function fromCloudflare(body: unknown): InfraEvent | null {
  const parsed = payloadSchema.safeParse(body);
  if (!parsed.success) return null;
  const p = parsed.data;
  // O tipo sai fora da moldura de texto externo: só passa se tiver cara de identificador (ex.: tunnel_health_event).
  const tipo = /^\w{1,80}$/.test(p.alert_type ?? '') ? (p.alert_type as string) : 'outro';
  const estado = p.alert_event === 'ALERT_STATE_EVENT_START' ? 'firing' : p.alert_event === 'ALERT_STATE_EVENT_END' ? 'resolved' : 'info';
  return {
    fonte: 'cloudflare',
    projeto: cfAlias(p.account_id),
    tipo,
    estado,
    gravidade: estado === 'firing' ? 'erro' : estado === 'info' && p.alert_type ? 'aviso' : 'info',
    alvo: null,
    // O correlation_id liga o fim ao começo do mesmo alerta. Sem ele, entram nome e texto: um alerta pode ficar aberto
    // a mais, mas o fim de um nunca encerra outro.
    identidade: p.alert_correlation_id
      ? [p.alert_type ?? '', 'id', p.alert_correlation_id]
      : [p.alert_type ?? '', 'texto', p.policy_id ?? '', p.name ?? '', p.text],
    titulo: p.name || p.policy_name || 'Cloudflare',
    texto: p.text,
    link: null,
    ocorridoEm: isoOrNull(p.ts === undefined ? undefined : p.ts * 1000), // ts em segundos
  };
}
