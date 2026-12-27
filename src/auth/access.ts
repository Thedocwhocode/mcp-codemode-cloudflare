import { createRemoteJWKSet, jwtVerify } from 'jose';
import { CONFIG } from '../config/load';
import type { ServicePermission } from '../config/types';

// O Cloudflare Access (OAuth gerenciado) fica na frente do Worker. Mesmo assim o Worker valida o JWT:
// sem isso, qualquer caminho que pulasse o Access cairia aberto.
export interface AccessEnv {
  ACCESS_TEAM_DOMAIN: string; // ex. "seu-time.cloudflareaccess.com"
  ACCESS_AUD: string; // "Application Audience (AUD) Tag" da aplicação Access
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export interface Identity {
  /** Como aparece na auditoria: o e-mail, ou "service:<client id>". */
  user: string;
  human: boolean;
  /** Permissão explícita de uma máquina (infra.config.json → services). Pessoa não usa permissão de máquina. */
  can(permission: ServicePermission): boolean;
}

/**
 * Devolve quem chamou: pessoa (tem e-mail) ou service token do Access (só common_name, o Client ID).
 * null se o JWT faltar, for inválido ou o Access não estiver configurado.
 */
export async function accessIdentity(request: Request, env: AccessEnv): Promise<Identity | null> {
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null;
  const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
  let jwks = jwksCache.get(issuer);
  if (!jwks) jwksCache.set(issuer, (jwks = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`))));
  try {
    const { payload } = await jwtVerify(token, jwks, { issuer, audience: env.ACCESS_AUD });
    if (typeof payload.email === 'string' && payload.email) return { user: payload.email, human: true, can: () => false };
    const id = payload.common_name;
    if (typeof id === 'string' && id) {
      const granted = Object.hasOwn(CONFIG.services, id) ? (CONFIG.services[id] ?? []) : [];
      return { user: `service:${id}`, human: false, can: (p) => granted.includes(p) };
    }
    return null;
  } catch {
    return null;
  }
}
