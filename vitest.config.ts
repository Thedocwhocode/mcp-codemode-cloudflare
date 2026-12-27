import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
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
        plugins: [cloudflareTest(async () => ({
            wrangler: { configPath: './wrangler.jsonc' },
            remoteBindings: false,
            // Binding só dos testes: o setup aplica as migrações de verdade no D1 local.
            miniflare: { bindings: { TEST_MIGRATIONS: await readD1Migrations(new URL('./migrations', import.meta.url).pathname) } },
          }))],
        test: { name: 'workers', include: ['test/workers/*.test.ts'], setupFiles: ['test/workers/setup.ts'] },
      },
    ],
  },
});
