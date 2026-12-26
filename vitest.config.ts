import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Nos testes, a configuração da instalação é sempre o fixture (nunca o infra.config.json de quem roda).
const alias = { 'infra-config': new URL('./test/fixtures/infra.config.test.json', import.meta.url).pathname };

export default defineConfig({
  test: {
    projects: [
      // Lógica pura (path, alias, redação, classificação): Node, sem runtime.
      { resolve: { alias }, test: { name: 'unit', include: ['test/*.test.ts'] } },
      // Durable Object de aprovação e o Worker inteiro: runtime do Workers (Miniflare), bindings locais.
      {
        resolve: { alias },
        plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' }, remoteBindings: false })],
        test: { name: 'workers', include: ['test/workers/*.test.ts'] },
      },
    ],
  },
});
