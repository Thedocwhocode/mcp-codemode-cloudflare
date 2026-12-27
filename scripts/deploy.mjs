// Publica o infra-cm: gera o wrangler.local.jsonc, aplica as migrações do D1 e só então publica o Worker.
// Para no primeiro erro. Com --dry-run (ou --help) o banco remoto não é tocado. Os argumentos vão para o `wrangler deploy`.
// Uso: npm run deploy [-- --dry-run]
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
// O wrangler aceita outras grafias (--dryRun, --dry-run=true). Aqui só uma vale, para nunca migrar o banco numa simulação.
const odd = args.find((a) => /^--(no-)?dry-?run/i.test(a) && a !== '--dry-run');
if (odd) {
  console.error(`use --dry-run (recebido: ${odd})`);
  process.exit(1);
}

function run(script, ...rest) {
  const { status, error } = spawnSync(process.execPath, [script, ...rest], { cwd: root, stdio: 'inherit' });
  if (error) console.error(error.message);
  if (status !== 0) process.exit(status ?? 1);
}
const WRANGLER = 'node_modules/wrangler/bin/wrangler.js';
const CONFIG = ['-c', 'wrangler.local.jsonc'];

run('scripts/render-wrangler.mjs');
if (!args.some((a) => ['--dry-run', '--help', '-h'].includes(a))) run(WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--remote', ...CONFIG);
run(WRANGLER, 'deploy', ...CONFIG, ...args);
