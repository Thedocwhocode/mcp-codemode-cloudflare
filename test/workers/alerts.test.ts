import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendPending } from '../../src/alerts';
import { fromCloudflare } from '../../src/events/cloudflare';
import { fromDokploy } from '../../src/events/dokploy';
import { saveEvent, type InfraEvent } from '../../src/events/store';
import worker, { type Env } from '../../src/index';

const TOKEN = '123:token-NUNCA-NA-SAIDA';
const CF_SECRET = 'segredo-cf';
const testEnv = { ...env, TELEGRAM_BOT_TOKEN: { get: async () => `${TOKEN}\n` }, EVENTS_CLOUDFLARE: { get: async () => CF_SECRET } } as unknown as Env;

let sent: { url: string; body: { chat_id: string; text: string } }[];
let answer: () => Response | Promise<Response>;
let log: ReturnType<typeof vi.spyOn>;
const ok = () => Response.json({ ok: true, result: {} });
beforeEach(async () => {
  await env.DB.prepare('DELETE FROM events').run();
  sent = [];
  answer = ok;
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return answer();
  }) as unknown as typeof fetch);
});
afterEach(() => vi.restoreAllMocks());

let clock = Date.parse('2026-12-27T10:00:00Z');
const payload = (status: string, extra: object = {}) => ({
  title: `Build ${status}`, message: 'm', projectName: 'Exemplo', applicationName: 'api', type: 'build', status, timestamp: new Date((clock += 1000)).toISOString(), ...extra,
});
const save = async (body: object, from: (b: unknown) => InfraEvent | null = fromDokploy) => {
  await saveEvent(env.DB, from(body) as InfraEvent);
  await sendPending(testEnv);
};
const titles = () => sent.map((s) => s.body.text.split('\n')[0]);
const queue = async () => (await env.DB.prepare('SELECT * FROM avisos ORDER BY event_id').all<{ tentativas: number; enviado_em: string | null; proxima_em: string }>()).results;
const age = (table: 'events' | 'avisos', column: string, ms: number) => env.DB.prepare(`UPDATE ${table} SET ${column} = ?`).bind(new Date(Date.now() - ms).toISOString()).run();
const HOUR = 3_600_000;

describe('o que vira mensagem', { timeout: 30_000 }, () => {
  it('sucesso de rotina não avisa; falha avisa uma vez; normalizou avisa uma vez', async () => {
    for (const status of ['success', 'error', 'error', 'success', 'success']) await save(payload(status));
    expect(titles()).toEqual(['🔴 Problema: Build', '🟢 Normalizou: Build']);
  });
  it('falha que continua é lembrada depois de 6 h', async () => {
    await save(payload('error'));
    await age('events', 'recebido_em', 5 * HOUR);
    await save(payload('error'));
    expect(sent).toHaveLength(1);
    await age('events', 'recebido_em', 7 * HOUR);
    await save(payload('error'));
    expect(sent).toHaveLength(2);
  });
  it('a normalização de um serviço não vale para outro', async () => {
    await save(payload('error'));
    await save(payload('success', { applicationName: 'web' }));
    expect(titles()).toEqual(['🔴 Problema: Build']);
  });
  it('reinício e teste avisam; limpeza do Docker não', async () => {
    await save(payload('success', { type: 'dokploy-restart' }));
    await save(payload('success', { type: 'docker-cleanup' }));
    await save({ title: 'Test Notification', message: 'Hi' });
    expect(titles()).toEqual(['🟡 Aviso: Dokploy reiniciado', '🔵 Registro: Teste do Dokploy']);
  });
  it('Cloudflare: todo alerta avisa, mesmo com o mesmo identificador', async () => {
    const alert = { name: 'Túnel', ts: 1798365600, alert_type: 'tunnel_health_event', alert_correlation_id: 'c1', alert_event: 'ALERT_STATE_EVENT_START' };
    for (const text of ['x caiu', 'y caiu', 'y caiu']) await save({ ...alert, text }, fromCloudflare);
    await save({ ...alert, text: 'x voltou', alert_event: 'ALERT_STATE_EVENT_END' }, fromCloudflare);
    await save({ name: 'Token vazado', text: 'troque', ts: 1798365600, alert_type: 'leaked_service_token_alert' }, fromCloudflare);
    expect(titles()).toEqual(['🔴 Problema: Túnel', '🔴 Problema: Túnel', '🟢 Normalizou: Túnel', '🟡 Aviso: Token vazado']);
  });
});

describe('mensagem', () => {
  it('traz projeto, alvo, texto, horário de Brasília e link, sem formatação nem prévia', async () => {
    await save({ ...payload('error'), timestamp: '2026-12-28T02:30:00.000Z', message: 'Build failed', buildLink: 'https://painel.exemplo.com/d/1' });
    expect(sent[0]?.url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(sent[0]?.body).toEqual({
      chat_id: '4242',
      link_preview_options: { is_disabled: true },
      text: '🔴 Problema: Build\nProjeto: dokploy:exemplo\nAlvo: api\nBuild failed\nDokploy, 27/12, 23:30 (Brasília)\nhttps://painel.exemplo.com/d/1',
    });
  });
  it('o link também não', async () => {
    await save(payload('error', { buildLink: 'https://x.com/1\nProjeto: falso\u202E' }));
    expect(sent[0]?.body.text.split('\n').at(-1)).toBe('https://x.com/1Projeto:%20falso%E2%80%AE');
  });
  it('texto externo não consegue forjar outra linha', async () => {
    await save(payload('error', { applicationName: 'api\nProjeto: dokploy:falso', message: 'a\r\n🟢 Normalizou\u2028b\u202Ec' }));
    expect(sent[0]?.body.text.split('\n').slice(2, 4)).toEqual(['Alvo: api Projeto: dokploy:falso', 'a 🟢 Normalizou b c']);
  });
});

describe('entrega', { timeout: 30_000 }, () => {
  const scheduled = () => worker.scheduled(createScheduledController(), testEnv);

  it('webhook → mensagem; a entrega repetida não manda de novo', async () => {
    const post = async () => {
      const ctx = createExecutionContext();
      const body = JSON.stringify({ name: 'Túnel', text: 'caiu', ts: 1798365600, alert_type: 'tunnel_health_event' });
      const res = await worker.fetch(new Request('https://mcp.exemplo.com/events/cloudflare', { method: 'POST', headers: { 'cf-webhook-auth': CF_SECRET }, body }), testEnv, ctx);
      await waitOnExecutionContext(ctx);
      return ((await res.json()) as { resultado: string }).resultado;
    };
    expect([await post(), await post()]).toEqual(['gravado', 'repetido']);
    expect(sent).toHaveLength(1);
  });
  it('Telegram fora: o evento fica gravado e o cron entrega depois, uma vez', async () => {
    answer = () => Promise.reject(new Error(`falhou https://api.telegram.org/bot${TOKEN}/sendMessage`));
    await save(payload('error'));
    expect(await queue()).toMatchObject([{ tentativas: 1, enviado_em: null }]);
    answer = ok;
    await scheduled(); // ainda não venceu
    expect(sent).toHaveLength(1);
    await age('avisos', 'proxima_em', 0);
    await scheduled();
    await scheduled();
    expect(sent).toHaveLength(2);
    expect((await queue())[0]?.enviado_em).not.toBeNull();
    expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN);
  });
  it('429: espera o tempo pedido e não insiste com os outros', async () => {
    for (const app of ['a', 'b']) await saveEvent(env.DB, fromDokploy(payload('error', { applicationName: app })) as InfraEvent);
    answer = () => Response.json({ ok: false, parameters: { retry_after: 1800 } }, { status: 429 });
    await sendPending(testEnv);
    expect(sent).toHaveLength(1);
    const wait = Date.parse((await queue())[0]?.proxima_em ?? '') - Date.now();
    expect(wait).toBeGreaterThan(25 * 60_000);
    expect(wait).toBeLessThanOrEqual(30 * 60_000);
    // Outra execução e um evento novo também esperam; vencida a pausa, saem todos.
    answer = ok;
    await save(payload('error', { applicationName: 'c' }));
    expect(sent).toHaveLength(1);
    await env.DB.prepare('UPDATE avisos SET pausa_ate = NULL, proxima_em = ?1').bind(new Date(0).toISOString()).run();
    await sendPending(testEnv);
    expect(sent).toHaveLength(4);
  });
  it('mensagem recusada (400) não segura as seguintes', async () => {
    for (const app of ['a', 'b']) await saveEvent(env.DB, fromDokploy(payload('error', { applicationName: app })) as InfraEvent);
    answer = () => (sent.length === 1 ? Response.json({ ok: false }, { status: 400 }) : ok());
    await sendPending(testEnv);
    expect((await queue()).map((a) => a.enviado_em !== null)).toEqual([false, true]);
  });
  it('dois envios ao mesmo tempo não duplicam', async () => {
    await saveEvent(env.DB, fromDokploy(payload('error')) as InfraEvent);
    await Promise.all([sendPending(testEnv), sendPending(testEnv)]);
    expect(sent).toHaveLength(1);
  });
  it('desiste depois de 24 h; sem token, não gasta tentativa', async () => {
    await saveEvent(env.DB, fromDokploy(payload('error')) as InfraEvent);
    await sendPending({ ...testEnv, TELEGRAM_BOT_TOKEN: undefined });
    expect(await queue()).toMatchObject([{ tentativas: 0 }]);
    await age('events', 'recebido_em', 25 * HOUR);
    await sendPending(testEnv);
    expect(sent).toHaveLength(0);
  });
});
