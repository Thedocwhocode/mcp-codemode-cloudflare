// Carrega e valida o infra.config.json. O módulo "infra-config" é um alias resolvido no build:
// wrangler (alias) → ./infra.config.json; testes (vitest) → test/fixtures/infra.config.test.json.
import raw from 'infra-config';
import { configSchema, type InfraConfig, type Project, type ProviderId } from './types';

function load(): InfraConfig {
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    // Falha na carga do módulo: o Worker não sobe com configuração inválida (fail-closed).
    throw new Error(`infra.config.json inválido: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}

export const CONFIG = load();

// Projeto embutido: o histórico do próprio infra-cm (D1). Só leitura e sem key.
const INFRA: Project = {
  alias: 'infra:central',
  provider: 'infra',
  keyBinding: '',
  mode: 'readonly',
  description: 'Histórico do infra-cm: eventos recebidos e auditoria',
  scope: {},
};

export const PROJECTS: Readonly<Record<string, Project>> = {
  ...Object.fromEntries(Object.entries(CONFIG.projects).map(([alias, p]) => [alias, { ...p, alias, provider: alias.split(':')[0] as ProviderId }])),
  [INFRA.alias]: INFRA,
};

/** O que o modelo vê em spec["x-projects"]: alias, provedor, modo, descrição e escopo. Nunca o binding. */
export const publicProjects = () =>
  Object.values(PROJECTS).map(({ alias, provider, mode, description, scope }) => ({ alias, provider, mode, description, scope }));
