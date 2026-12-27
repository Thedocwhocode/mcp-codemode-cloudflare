// Baixa os specs OpenAPI dos provedores para spec/raw/ (fora do git). Depois: npm run spec:build.
//   Cloudflare: github.com/cloudflare/api-schemas (fixe um commit com CF_SCHEMA_REF=<sha> para reprodutibilidade)
//   Hostinger:  developers.hostinger.com/openapi/openapi.json
//   Dokploy:    a SUA instância (a v0.32 mudou endpoints; o spec tem de ser da versão que roda)
// Uso: node scripts/spec-pull.mjs [dokploy|cf|hostinger ...]
//   Dokploy pede a URL e a key no terminal (a key não aparece na tela). Também aceita DOKPLOY_URL e
//   DOKPLOY_API_KEY no ambiente, para uso em script.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const CF_REF = process.env.CF_SCHEMA_REF ?? 'main';
const SOURCES = {
  cf: { out: 'spec/raw/cloudflare.json', url: `https://raw.githubusercontent.com/cloudflare/api-schemas/${CF_REF}/openapi.json` },
  hostinger: { out: 'spec/raw/hostinger.json', url: 'https://developers.hostinger.com/openapi/openapi.json' },
  dokploy: { out: 'spec/raw/dokploy.json' },
};

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // O prompt sai uma vez, antes; durante a leitura nada é escrito (o readline redesenha a linha a
      // cada Backspace, prompt + o que foi digitado, e isso mostraria a key).
      process.stdout.write(question);
      rl._writeToOutput = () => {};
    }
    rl.question(hidden ? '' : question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, { headers: { accept: 'application/json', ...headers } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const text = await res.text();
  JSON.parse(text); // falha cedo se não for JSON
  return text;
}

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SOURCES);
mkdirSync('spec/raw', { recursive: true });
for (const id of wanted) {
  const src = SOURCES[id];
  if (!src) {
    console.error(`provedor desconhecido: ${id} (use dokploy, cf ou hostinger)`);
    process.exit(2);
  }
  let text;
  if (id === 'dokploy') {
    const base = (process.env.DOKPLOY_URL || (await ask('URL do Dokploy (ex. https://dokploy.seu-dominio.com): '))).replace(/\/+$/, '');
    const key = process.env.DOKPLOY_API_KEY || (await ask('API key do Dokploy (somente leitura basta): ', { hidden: true }));
    text = await fetchJson(`${base}/api/settings.getOpenApiDocument`, { 'x-api-key': key });
  } else {
    text = await fetchJson(src.url);
  }
  writeFileSync(src.out, text);
  const spec = JSON.parse(text);
  console.log(`${id}: ${spec.info?.title ?? '?'} ${spec.info?.version ?? '?'}, ${Object.keys(spec.paths ?? {}).length} paths → ${src.out}`);
}
console.log('Próximo passo: npm run spec:build && npm run spec:classify');
