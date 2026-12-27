// Limite de chamadas por credencial, estrito: um Durable Object por keyBinding confere e soma na mesma
// transação (a binding `ratelimits` da Cloudflare é aproximada e por localização; não basta para os 90/min
// da Hostinger). Janela fixa de 60 s.
import { DurableObject } from 'cloudflare:workers';

const WINDOW_MS = 60_000;

export class RateLimiter extends DurableObject {
  /** Consome uma unidade; devolve quanto esperar (ms) se o limite da janela já foi atingido. */
  async take(limit: number): Promise<{ ok: boolean; retryAfterMs: number }> {
    const now = Date.now();
    const start = Math.floor(now / WINDOW_MS) * WINDOW_MS;
    const stored = (await this.ctx.storage.get<{ start: number; count: number }>('w')) ?? { start, count: 0 };
    const win = stored.start === start ? stored : { start, count: 0 };
    if (win.count >= limit) return { ok: false, retryAfterMs: start + WINDOW_MS - now };
    await this.ctx.storage.put('w', { start, count: win.count + 1 });
    return { ok: true, retryAfterMs: 0 };
  }
}

export type RateLimiterNamespace = DurableObjectNamespace<RateLimiter>;

export async function takeToken(ns: RateLimiterNamespace | undefined, credential: string, limit: number) {
  if (!ns) return { ok: true, retryAfterMs: 0 }; // sem binding (ex.: testes unitários): sem limite
  return ns.get(ns.idFromName(credential)).take(limit);
}
