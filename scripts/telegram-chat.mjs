// Descobre o ID da sua conversa com o bot e grava em telegram.chatId no infra.config.json.
// Antes: crie o bot no @BotFather, abra a conversa com ele e mande "oi".
// Uso: npm run telegram:chat   (o token é pedido aqui, não aparece na tela e não é gravado)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { ask } from './lib/ask.mjs';

const FILE = 'infra.config.json';
const stop = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (!existsSync(FILE)) stop(`falta ${FILE}: rode dentro da pasta do infra-cm`);

const token = await ask('Token do bot (não aparece na tela): ', { hidden: true });
if (!/^\d+:[\w-]{30,}$/.test(token)) stop('isso não parece um token do BotFather (formato 123456:ABC...)');

async function api(method) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`).catch(() => null);
  const body = await res?.json().catch(() => null);
  if (!body?.ok) stop(`o Telegram recusou ${method}: ${body?.description ?? 'sem resposta'}`);
  return body.result;
}
const bot = await api('getMe');
const chats = new Map((await api('getUpdates')).flatMap((u) => (u.message ? [[String(u.message.chat.id), u.message.chat]] : [])));
if (!chats.size) stop(`nenhuma conversa ainda: mande "oi" para @${bot.username} no Telegram e rode de novo`);

for (const [id, chat] of chats) {
  // Qualquer pessoa pode escrever para um bot: quem confirma que a conversa é a certa é você.
  const name = [chat.title, chat.first_name, chat.last_name, chat.username && `@${chat.username}`].filter(Boolean).join(' ');
  if (!/^s(im)?$/i.test(await ask(`Mandar os avisos para "${name}" (${chat.type}, ID ${id})? [s/N] `))) continue;
  const cfg = JSON.parse(readFileSync(FILE, 'utf8'));
  writeFileSync(FILE, `${JSON.stringify({ ...cfg, telegram: { chatId: id } }, null, 2)}\n`);
  console.log(`Gravado em ${FILE}. Próximo passo: guardar o token no segredo telegram_bot_token e rodar npm run deploy.`);
  process.exit(0);
}
stop('nada foi gravado');
