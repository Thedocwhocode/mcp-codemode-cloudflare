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

// Quem responde "não" à pergunta do wrangler sai do apply com código 0: só a lista diz se ficou algo pendente.
function assertMigrated() {
  const { status, stdout } = spawnSync(process.execPath, [WRANGLER, 'd1', 'migrations', 'list', 'DB', '--remote', ...CONFIG], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'inherit'],
  });
  if (status === 0 && stdout.includes('No migrations to apply')) return;
  console.error(`${stdout ?? ''}\nNada foi publicado: ainda há migração pendente no D1 (ou não deu para conferir). Rode de novo e confirme a migração.`);
  process.exit(status || 1);
}
const WRANGLER = 'node_modules/wrangler/bin/wrangler.js';
const CONFIG = ['-c', 'wrangler.local.jsonc'];

run('scripts/render-wrangler.mjs');
if (!args.some((a) => ['--dry-run', '--help', '-h'].includes(a))) {
  run(WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--remote', ...CONFIG);
  assertMigrated();
}
run(WRANGLER, 'deploy', ...CONFIG, ...args);
