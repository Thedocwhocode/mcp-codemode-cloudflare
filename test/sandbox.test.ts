import { describe, expect, it, vi } from 'vitest';
import { sandboxCode } from '../src/mcp/sandbox';

// A raiz do @cloudflare/codemode importa módulos cloudflare:, que o Node não carrega. Aqui só importa o
// formato do código gerado; o normalizeCode real roda nos testes do Workers e em produção.
vi.mock('@cloudflare/codemode', () => ({ normalizeCode: (code: string) => code.trim() }));

const spec = {
  paths: { '/cf/zones': { get: { parameters: [{ $ref: '#/components/parameters/cf_page' }] } } },
  components: { parameters: { cf_page: { name: 'page', in: 'query' } } },
};

// Roda o código gerado como o Dynamic Worker rodaria: uma função async com __host no escopo.
async function evaluate(code: string, host: unknown) {
  const fn = new Function('__host', `return (${code})();`) as (h: unknown) => Promise<unknown>;
  return fn(host);
}

describe('código do sandbox', () => {
  it('search: spec com $ref resolvida e sem codemode.request', async () => {
    const out = await evaluate(
      sandboxCode('async () => { const s = await codemode.spec(); return [s.paths["/cf/zones"].get.parameters[0].name, typeof codemode.request]; }', spec, false),
      {},
    );
    expect(out).toEqual(['page', 'undefined']);
  });
  it('execute: codemode.request chega ao host', async () => {
    const seen: unknown[] = [];
    const out = await evaluate(
      sandboxCode('async () => codemode.request({ project: "cf:conta", method: "GET", path: "/cf/zones" })', spec, true),
      { request: async (o: unknown) => (seen.push(o), 'ok') },
    );
    expect(out).toBe('ok');
    expect(seen).toEqual([{ project: 'cf:conta', method: 'GET', path: '/cf/zones' }]);
  });
  it('"<" do spec não fecha tags de script', () => {
    expect(sandboxCode('async () => 1', { a: '</script>' }, false)).not.toContain('</script>');
  });
});
