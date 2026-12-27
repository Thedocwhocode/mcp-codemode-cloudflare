// Um pedido do modelo (ou, nas próximas fases, de runbook/painel/n8n) passa sempre por aqui, nesta ordem:
// projeto → rota (prefixo do provedor) → path e método → valor mascarado → recusas fixas → política → escopo → nível da tool
// → modo do projeto → aprovação → limite de taxa → chamada. Qualquer falha recusa antes de tocar a API.
import { readInfra } from '../history';
import type { Plan, ApprovalsNamespace } from '../policy/approvals';
import { createApproval, summarize } from '../policy/approvals';
import { decide, matchPolicy, type OpClass } from '../policy/classify';
import { denyReason } from '../policy/deny';
import { takeToken, type RateLimiterNamespace } from '../policy/ratelimit';
import { scopeError } from '../policy/scope';
import { routePath, RouteError } from '../providers';
import { callUpstream, redact, REDACTED, RequestError, resolveProject, validatePath, type ProjectRequest, type UpstreamEnv } from '../upstream/client';

/** Nível da tool que originou o pedido: `execute` só lê; `execute_write` lê e escreve. */
export type Tier = 'read' | 'write';

export interface CoreEnv {
  DB: D1Database;
  APPROVALS: ApprovalsNamespace;
  RATE_LIMITER?: RateLimiterNamespace;
}

export interface Checked {
  alias: string;
  cls: OpClass;
  decision: 'allow' | 'approval';
  run: () => Promise<unknown>;
}

/** Valida tudo o que não depende de executar. Lança RequestError com uma mensagem que o modelo consegue usar. */
export function check(env: CoreEnv & UpstreamEnv, req: ProjectRequest, tier: Tier): Checked {
  const [alias, project] = resolveProject(req.project);
  let routed;
  try {
    routed = routePath(req.path);
  } catch (e) {
    throw new RequestError(e instanceof RouteError ? e.message : 'path inválido', 'path sem prefixo de provedor');
  }
  const { provider, inner } = routed;
  if (provider.id !== project.provider) {
    throw new RequestError(`"${alias}" é um projeto ${PROVIDER_LABEL[project.provider]}; o path ${req.path} é do ${provider.label}`, 'path de outro provedor');
  }
  validatePath(provider, inner);
  if (!(provider.methods as readonly string[]).includes(req.method)) {
    throw new RequestError(`${provider.label} aceita os métodos ${provider.methods.join(', ')}`);
  }
  // O valor mascarado de uma leitura não pode voltar numa escrita: sobrescreveria o segredo de verdade no provedor.
  if (JSON.stringify([req.query, req.body]).includes(REDACTED)) {
    throw new RequestError(`o pedido contém "${REDACTED}", que é a máscara de um segredo: omita esse campo para manter o valor atual`);
  }
  const denied = denyReason(req.method, req.path);
  if (denied) throw new RequestError(`recusado sempre: ${req.method} ${req.path} (${denied})`);

  const match = matchPolicy(req.method, req.path);
  const outOfScope = scopeError(provider, project, match.cls, match.params);
  if (outOfScope) throw new RequestError(outOfScope);
  if (tier === 'read' && match.cls !== 'read') {
    throw new RequestError(`${req.method} ${req.path} é ${match.cls}: a tool "execute" só lê; use "execute_write"`);
  }
  const decision = decide(project.mode, match.cls);
  if (decision === 'deny') {
    throw new RequestError(
      match.cls === 'billable' ? `${req.path} gera cobrança: nunca é executado` : `"${alias}" é ${project.mode}: ${req.path} (${match.cls}) não é permitido`,
    );
  }

  const run = async () => {
    if (decision === 'approval') {
      const plan: Plan = { project: alias, method: req.method, path: req.path, query: req.query, body: req.body };
      const approvalId = await createApproval(env.APPROVALS, plan);
      return { approval_required: true, approvalId, expira_em_min: 10, plano: redact(summarize(plan), provider.sensitiveFields) };
    }
    return execute(env, alias, req);
  };
  return { alias, cls: match.cls, decision, run };
}

/** Chama a API já com a política conferida (pedido comum permitido, ou plano aprovado). */
export async function execute(env: CoreEnv & UpstreamEnv, alias: string, req: Omit<ProjectRequest, 'project'>): Promise<unknown> {
  const [, project] = resolveProject(alias);
  const { provider, inner } = routePath(req.path);
  if (provider.id === 'infra') return readInfra(env.DB, inner, req.query); // histórico local: sem key nem API externa
  // O balde é da credencial real (o segredo guardado), não do binding: dois bindings podem apontar para a mesma key.
  const quota = await takeToken(env.RATE_LIMITER, `${provider.id}:${project.secretName ?? project.keyBinding.toLowerCase()}`, provider.perMinute);
  if (!quota.ok) {
    throw new RequestError(`limite de ${provider.perMinute} chamadas/min ao ${provider.label} para esta key; tente em ${Math.ceil(quota.retryAfterMs / 1000)} s`);
  }
  return callUpstream(env, provider, project, inner, req);
}

const PROVIDER_LABEL = { dokploy: 'Dokploy', cf: 'Cloudflare', hostinger: 'Hostinger', infra: 'infra-cm' } as const;
