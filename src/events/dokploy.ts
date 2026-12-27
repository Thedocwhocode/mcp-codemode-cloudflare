// Webhook "Custom" do Dokploy (v0.32: packages/server/src/utils/notifications/*.ts) → InfraEvent.
// O errorMessage não é lido de propósito: log de build pode trazer segredo. Fica o link; o agente lê o log se precisar.
import { z } from 'zod';
import { PROJECTS } from '../config/load';
import { clip, isoOrNull, safeLink, type InfraEvent } from './store';

const str = z.string().optional().catch(undefined);
const payloadSchema = z.object({
  title: z.string().min(1),
  message: str,
  type: str,
  status: str,
  alertType: str,
  projectName: str,
  applicationName: str,
  applicationType: str,
  databaseType: str,
  serviceType: str,
  databaseName: str,
  volumeName: str,
  serverName: str,
  buildLink: str,
  timestamp: str,
});
type Payload = z.infer<typeof payloadSchema>;

const slug = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Nome do projeto no Dokploy → alias: primeiro o campo dokployProject da configuração, depois o nome do alias. */
export function dokployAlias(projectName: string | undefined): string | null {
  if (!projectName) return null;
  const all = Object.values(PROJECTS).filter((p) => p.provider === 'dokploy');
  const hit = all.find((p) => p.dokployProject === projectName) ?? all.find((p) => !p.dokployProject && p.alias === `dokploy:${slug(projectName)}`);
  return hit?.alias ?? null;
}

// Nos backups de banco e de volume, "type" traz o resultado (success/error), não o tipo: vale o campo que só eles têm.
function kind(p: Payload): string {
  if (p.alertType === 'server-threshold') return 'server-threshold';
  if (p.databaseName) return 'database-backup';
  if (p.volumeName) return 'volume-backup';
  if (p.type && ['build', 'docker-cleanup', 'dokploy-restart', 'dokploy-backup'].includes(p.type)) return p.type;
  return p.type || p.status ? 'outro' : 'teste'; // testCustomConnection manda só title, message e timestamp
}

/** O link do build traz o ID do serviço: é o que separa a "api" de production da "api" de staging (o payload não diz o ambiente). */
function serviceId(link: string | undefined): string | null {
  return link && URL.canParse(link) ? new URL(link).searchParams.get('service') : null;
}

// Tipos em que um sucesso encerra a falha anterior do mesmo alvo.
const RECOVERS = new Set(['build', 'database-backup', 'volume-backup', 'dokploy-backup']);

export function fromDokploy(body: unknown): InfraEvent | null {
  const parsed = payloadSchema.safeParse(body);
  if (!parsed.success) return null;
  const p = parsed.data;
  const tipo = kind(p);
  const failed = p.status === 'error' || p.status === 'alert';
  const projeto = dokployAlias(p.projectName);
  const recurso = p.databaseName ?? p.volumeName;
  // Projeto sem alias aparece pelo nome no alvo.
  const alvo = [projeto ? '' : p.projectName, p.applicationName, recurso].filter(Boolean).join('/') || p.serverName;
  const servico = serviceId(p.buildLink);
  // Sem aplicação nem banco, o alvo é o servidor. CPU e memória do mesmo servidor são problemas diferentes.
  const servidor = p.applicationName || recurso ? undefined : p.serverName;
  const medida = tipo === 'server-threshold' ? p.type : undefined;
  return {
    fonte: 'dokploy',
    projeto,
    tipo,
    estado: failed ? 'firing' : RECOVERS.has(tipo) && p.status === 'success' ? 'resolved' : 'info',
    gravidade: p.status === 'error' ? 'erro' : p.status === 'alert' || tipo === 'dokploy-restart' ? 'aviso' : 'info',
    alvo: clip(alvo, 120) || null,
    // Sem o ID (backups), valem os nomes: ali o Dokploy não informa o ambiente.
    identidade: servico
      ? [tipo, 'servico', servico]
      : [tipo, 'nomes', ...[p.projectName, p.applicationName, p.applicationType, p.databaseType, p.serviceType, recurso, servidor, medida].map((v) => v ?? '')],
    titulo: p.title,
    texto: p.message ?? '',
    link: safeLink(p.buildLink),
    ocorridoEm: isoOrNull(p.timestamp),
  };
}
