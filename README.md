# infra-cm

Servidor MCP remoto em **Code Mode** (padrão *search + execute*) num Cloudflare Worker, protegido pelo
**Cloudflare Access**, que coloca três APIs de infraestrutura atrás de **uma política só**:

| Provedor | O que entra | Prefixo do path |
|---|---|---|
| [Dokploy](https://dokploy.com) (privado, atrás de um Cloudflare Tunnel) | projetos, apps, deploys, logs, saúde do servidor | `/dokploy/…` |
| Cloudflare | zonas e DNS, Tunnels, Access, notificações, Workers (leitura), certificados | `/cf/…` |
| Hostinger | VPS (métricas, ações, snapshots, backups) e DNS | `/hostinger/api/…` |
| infra-cm (embutido, só leitura) | histórico: eventos recebidos e auditoria | `/infra/…` |

Em vez de uma tool por endpoint (os três somam milhares), o servidor expõe quatro:

| Tool | O que faz |
|---|---|
| `search` | o modelo escreve código que filtra o OpenAPI unificado e devolve só as operações relevantes |
| `execute` | código que **só lê** as APIs, por `codemode.request({ project, method, path, query, body })` |
| `execute_write` | código que lê e escreve; operação destrutiva vira um **plano com `approvalId`** |
| `approve` | executa um plano destrutivo aprovado pelo usuário, uma vez, em até 10 minutos |

O código do modelo roda num **sandbox sem rede**. A única saída é `codemode.request()`, atendida pelo Worker,
que valida a chamada, aplica a política e injeta a key. **A key nunca chega ao modelo.** Separar `execute` de
`execute_write` deixa o cliente liberar leituras sem perguntar e pedir confirmação para escrita.

> O infra-cm é a evolução do servidor que antes atendia só o Dokploy (`dokploy-cm`). A migração está em
> [Virada do dokploy-cm](#virada-do-dokploy-cm).

[![Vídeo de 22 s: 604 tools viram 3](docs/demo.jpg)](docs/demo.mp4)

*Vídeo de 22 s da versão de uma API ([`docs/demo.mp4`](docs/demo.mp4)). Diagrama da mesma versão em
[`docs/arquitetura.html`](docs/arquitetura.html).*

## O que acontece numa chamada

1. O Access confere o login; o Worker revalida o JWT. O `/mcp` é **só para pessoas** (JWT com e-mail): service token é recusado.
2. O código roda num Dynamic Worker sem rede. Cada `codemode.request()` volta para o Worker, que confere, nesta ordem:
   - **projeto**: alias `provedor:nome` do `infra.config.json`;
   - **rota**: o prefixo do path tem de ser do mesmo provedor do projeto;
   - **path e método**: sem host, `..`, `//`, query ou barra codificada;
   - **recusas fixas** (`src/policy/deny.ts`): compras, reinstalação de VPS, senhas e chaves, tokens de API,
     segredos de Worker, criar ou apagar zona, GraphQL. Valem mesmo que alguém edite a tabela de política;
   - **política** (`policy/classification.json`): `read`, `write`, `destructive` ou `billable`. Fora da tabela = `destructive`;
   - **escopo**: `zone_id`, `account_id`, `virtualMachineId` e `domain` do path precisam estar no escopo do projeto;
   - **tool**: `execute` só aceita `read`;
   - **modo**: `readonly` só lê; `readwrite` escreve; `destructive` vira plano; `billable` nunca roda;
   - **limite de taxa por key** (um Durable Object por credencial; Hostinger ~80/min, Cloudflare ~200/min).
3. A key sai do Secrets Store e vai no header. Campos sensíveis voltam `[REDACTED]`, e um pedido que
   contenha esse texto é recusado (apagaria o segredo real). Texto bruto (logs) volta
   entre marcadores `«dados-não-confiáveis …»`, para o modelo tratar como dado, não como instrução.
4. Uma linha de auditoria vai para os Workers Logs e para o D1: quem, projeto, operação, classe, resultado e motivo. Nunca
   argumentos nem respostas: num pedido recusado, o path é cortado no primeiro caractere inválido.

## Memória: eventos e auditoria

Um banco D1 guarda o que aconteceu (`events`) e quem fez o quê (`audit`). As rotas:

| Rota | Quem pode | Para quê |
|---|---|---|
| `POST /events/dokploy` | service token com `events:dokploy` **e** o header `X-Infra-Secret` | webhook Custom do Dokploy: builds, backups, limpeza, reinício |
| `POST /events/cloudflare` | quem tem o segredo no header `cf-webhook-auth` (caminho público no Access) | Cloudflare Notifications: Tunnel, certificados, etc. |
| `GET /api/events` | pessoa, ou service token com `api:read` | consulta por painel ou n8n |
| `GET /api/audit` | só pessoa | quem fez o quê |

O agente lê o mesmo histórico com `execute`: projeto `infra:central`, paths `/infra/events` e `/infra/audit`. Filtros:
`project`, `since`, `until`, `limit` (até 100), `cursor`; nos eventos, também `source`, `type` e `state`; na auditoria, `status`.

- Problema e recuperação têm o mesmo `fingerprint`: `firing` abre, `resolved` encerra. Exceção: alerta da Cloudflare sem
  `alert_correlation_id` só casa se nome e texto forem iguais; se não casar, fica aberto, e o estado real está na API.
- O build se identifica pelo ID do serviço, então production e staging não se misturam. Os **backups** do Dokploy não informam
  o ambiente: com nomes iguais em dois ambientes, o sucesso de um encerra a falha do outro. Use nomes diferentes.
- Entrega repetida é gravada uma vez só, desde que a fonte mande a data. Sem data (como no teste da Cloudflare), cada
  entrega vira um registro.
- O `errorMessage` do Dokploy **não** é gravado (log de build pode trazer segredo); fica o link do build.
- Título, texto, alvo e link dos eventos são externos: saem juntos em `descricao`, entre os marcadores `«dados-não-confiáveis …»`.
- Webhook recusado (corpo grande demais ou formato estranho) não vira evento, mas deixa uma linha nos Workers Logs.
- Se o D1 cair, as operações continuam e a auditoria fica nos Workers Logs.

### Ligar os webhooks

Tudo começa desligado (rota desligada responde 404).

1. No `infra.config.json`, ligue `"events": { "dokploy": true, "cloudflare": true }`.
2. Crie os segredos `events_dokploy` e `events_cloudflare` (valores longos e aleatórios), como as outras keys (passo 3
   da instalação).
3. Zero Trust: crie o service token `dokploy-webhook` e uma policy **Service Auth** para ele na aplicação. Ponha o Client
   ID (já termina em `.access`) em `"services": { "<Client ID>": ["events:dokploy"] }`.
4. Na aplicação do Access, em **Destinations → Public path overrides**, libere **só** `/events/cloudflare`.
5. `npm run deploy`.
6. Dokploy → Notifications → **Custom**: URL `https://mcp.seu-dominio.com/events/dokploy`, headers `CF-Access-Client-Id`,
   `CF-Access-Client-Secret` e `X-Infra-Secret`. Use o botão de teste.
7. Cloudflare → Notifications → Destinations → **Webhooks**: URL `https://mcp.seu-dominio.com/events/cloudflare` e o
   segredo.

O evento se liga ao projeto pelo nome no Dokploy (`MedGap` → `dokploy:medgap`). Se o nome for outro, informe
`"dokployProject": "Nome no Dokploy"` no projeto.

### Avisos no Telegram

O bot só **envia**: não lê mensagens, não recebe comandos e não aprova nada.

| Evento | Vira mensagem? |
|---|---|
| Dokploy: build ou backup falhou | sim, na primeira falha; se continuar falhando, um lembrete a cada 6 h, no mínimo |
| Dokploy: voltou a funcionar depois de falhar | sim |
| Dokploy: reiniciou, ou botão de teste | sim |
| Dokploy: sucesso de rotina, limpeza do Docker | não (fica no histórico) |
| Cloudflare: qualquer alerta ligado ao webhook | sim |

1. No Telegram, crie o bot com o **@BotFather** (`/newbot`), abra a conversa com ele e mande "oi".
2. `npm run telegram:chat`: pede o token (sem mostrar), acha a sua conversa, pede confirmação e grava
   `"telegram": { "chatId": "…" }` no `infra.config.json`.
3. Só então guarde o token no segredo `telegram_bot_token`, como as outras keys (passo 3 da instalação): o
   `openbao-sync.sh` só copia esse segredo quando `telegram` está na configuração.
4. `npm run deploy` e use o botão de teste do Dokploy.

O aviso entra no banco junto com o evento. Se o Telegram falhar, um cron tenta de novo a cada 5 minutos ou mais, por até
24 h; a falha fica nos Workers Logs. A mensagem passa pelos servidores do Telegram com nome do projeto, alvo, texto e link,
nunca com o log do build. Se você trocar o `chatId`,
os avisos ainda pendentes vão para a conversa nova. Para desligar, tire `telegram` da configuração e publique.

## Por que não um MCP comum

| | MCP comum (local, stdio) | infra-cm |
|---|---|---|
| Quem pode usar | quem tem o arquivo com a key | só quem passa no **Cloudflare Access**, com o JWT revalidado no Worker |
| Onde fica a key | em texto na máquina | no **OpenBao** (fonte) e no **Secrets Store** (cópia que o Worker lê); o modelo nunca vê |
| O que o modelo pode chamar | tudo o que a key permite | só operações do spec, do projeto certo, dentro do escopo e do modo |
| Operação destrutiva | executa direto | vira **plano**; só roda com `approve`, uma vez, com a política conferida de novo |
| Token sem escopo (Hostinger) | poder da conta inteira | contido por modo, escopo e recusas fixas no Worker |
| Contexto do agente | uma definição por endpoint | quatro tools, custo fixo |
| Revogar acesso | trocar a key em todas as máquinas | tirar o e-mail da policy do Access |

## Custo

Tudo roda no plano **Workers Paid (US$ 5/mês)**, obrigatório para os Dynamic Workers do sandbox.

| Recurso | Incluso | Uso |
|---|---|---|
| Dynamic Workers (sandbox) | **1.000 únicos por mês**; depois, US$ 0,002 por Dynamic Worker por dia | 1 por `search`, `execute` ou `execute_write` (cada chamada tem código novo) |
| Requests de Worker | 10 milhões/mês | 1 por chamada |
| CPU | 30 milhões de ms/mês | poucos ms; esperar a API não conta |
| Durable Objects (aprovações, limite de taxa) | 1 milhão de requests/mês | 1 por chamada à API |
| Access, Tunnel, Workers VPC, Secrets Store | sem custo (Access grátis até 50 usuários; VPC em beta) | — |

**Na prática:** até ~1.000 chamadas de tool por mês saem pelos US$ 5. Com 100 chamadas por dia (~3.000 no mês),
o excedente fica em torno de US$ 4. Cada `execute` pode fazer até 50 chamadas às APIs, então faça o trabalho
inteiro numa execução em vez de muitas pequenas. A Cloudflare não tem teto de gasto para Workers: crie um alerta
em **Manage Account → Notifications → Billing**.

Preços conferidos em dezembro de 2026:
[Workers](https://developers.cloudflare.com/workers/platform/pricing/) ·
[Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/pricing/) ·
[Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) ·
[Workers VPC](https://developers.cloudflare.com/workers-vpc/).

## Instalação

A skill [`codemode-mcp-deploy`](skills/codemode-mcp-deploy/SKILL.md) conduz tudo isto em etapas com confirmação.

### 0. Pré-requisitos

- Conta Cloudflare com **Workers Paid** e um domínio nela (para `mcp.seu-dominio.com`).
- Node 22.18+ (os scripts validam a configuração com o mesmo esquema do Worker) e `npx wrangler login`.
- Keys: Dokploy v0.32 (uma key com escopo por projeto e uma somente leitura), token Cloudflare (leitura; escrita
  só onde precisar) e token Hostinger.
- Opcional, recomendado: **OpenBao** (ou Vault) para guardar as keys.

```bash
git clone https://github.com/Thedocwhocode/mcp-codemode-cloudflare && cd mcp-codemode-cloudflare
npm ci
```

### 1. `infra.config.json` (fora do git)

```bash
cp infra.config.example.json infra.config.json
```

Cada projeto é `provedor:nome`, com `keyBinding`, `secretName`, `mode`, `description` e `scope`
(Cloudflare: `account_id`, `zone_id`; Hostinger: `virtualMachineId`, `domain`). O bloco `deploy` tem a rota, o
Access, o Secrets Store, o banco D1 e o VPC do Dokploy. Nada disso é segredo; as keys ficam fora.

Crie o banco do histórico e copie o `database_id` para `deploy.d1DatabaseId`:

```bash
npx wrangler d1 create infra-cm
```

### 2. Spec e política

```bash
npm run spec:pull       # Cloudflare, Hostinger e o Dokploy da SUA instância (pede URL e key, sem eco)
npm run spec:build      # spec unificado e enxuto em spec/openapi.json (falha acima de 1,5 MB)
npm run spec:classify   # policy/classification.json: "MÉTODO /prefixo/path" → classe
```

Revise o diff da política. Regras em `scripts/policy-rules.mjs`: no Dokploy, verbos como `remove`, `stop`,
`reload`, `saveEnvironment` são `destructive`; na Cloudflare e na Hostinger, **toda escrita é destrutiva**, exceto
uma lista curta (notificações; ligar VPS parada; adicionar registro DNS).

### 3. Keys

Com OpenBao, cada key fica em `secret/infra-cm/<secretName>` (campo `value`). Na VM do OpenBao:

```bash
INFRA_CONFIG=/caminho/infra.config.json ops/openbao-sync.sh --dry-run   # lista o que faria, sem valores
INFRA_CONFIG=/caminho/infra.config.json ops/openbao-sync.sh             # grava no Secrets Store
```

O script usa um token Cloudflare só com **Secrets Store Write** (guardado no próprio OpenBao, em
`cf_secrets_store_write`), não imprime valores e pode rodar todo dia pelo timer em
[`ops/infra-cm-sync.timer`](ops/infra-cm-sync.timer). Se a VM cair, o Worker segue com a última cópia.

Sem OpenBao: `npx wrangler secrets-store secret create <STORE_ID> --name <secretName> --scopes workers --remote`
(o valor é pedido sem aparecer na tela).

### 4. Cloudflare Access

1. Zero Trust → **Access → Applications → Self-hosted**, domínio `mcp.seu-dominio.com`.
2. Policy **Allow** com o seu e-mail; ligue **Managed OAuth**.
3. Copie o **AUD tag** e o domínio do time para `deploy.accessAud` e `deploy.accessTeamDomain`.

### 5. Dokploy privado: Tunnel + Workers VPC

Tunnel **sem** Public Hostname, `cloudflared` no servidor do Dokploy
([`infra/cloudflared.service`](infra/cloudflared.service); token num arquivo `0600`), depois:

```bash
npx wrangler vpc service create dokploy --type http --tunnel-id <TUNNEL_ID> --ipv4 127.0.0.1 --http-port 3000
```

e o ID em `deploy.dokployVpcServiceId`.

### 6. Verificar, testar e publicar

```bash
npm run config:render                                              # gera wrangler.local.jsonc (fora do git)
node skills/codemode-mcp-deploy/scripts/check-config.mjs .         # só lê arquivos locais
npm run typecheck && npm test
npm run deploy -- --dry-run                                        # monta o pacote sem publicar nem tocar no banco
npm run deploy                                                     # migrações do D1 e deploy (wrangler.local.jsonc)
curl -i https://mcp.seu-dominio.com/mcp                            # sem login: 401 do Access
```

### 7. Conectar no Claude Code

```bash
claude mcp add --scope user --transport http infra-cm https://mcp.seu-dominio.com/mcp
claude mcp login infra-cm
```

Libere sem perguntar só `search` e `execute`; nunca `execute_write` nem `approve`.

## Virada do dokploy-cm

O infra-cm **substitui** o dokploy-cm no mesmo lugar: mesmo Worker, mesma rota, mesmos Durable Objects.

1. Antes de atualizar o checkout, guarde os arquivos antigos:
   ```bash
   mkdir -p ../dokploy-cm-backup && cp src/config/projects.ts src/config/api.ts wrangler.jsonc ../dokploy-cm-backup/
   git checkout -- src/config wrangler.jsonc && git pull
   npm ci && npm run config:migrate ../dokploy-cm-backup
   ```
   O `config:migrate` gera o `infra.config.json` com os projetos como `dokploy:<nome>` e **mantém o nome do Worker**.
2. Crie o banco D1 (passo 1 da instalação) e siga o passo 6. As keys atuais continuam valendo. Os projetos `cf:*` e
   `hostinger:*` podem entrar depois (veja o exemplo).
3. Troque o servidor no Claude Code:
   ```bash
   claude mcp remove dokploy-cm
   claude mcp add --scope user --transport http infra-cm https://mcp.seu-dominio.com/mcp
   claude mcp login infra-cm
   ```

Mudanças que o agente percebe: aliases com provedor (`dokploy:medgap`), paths com prefixo (`/dokploy/project.all`)
e escrita pela tool `execute_write`. A skill `codemode-mcp` já ensina o formato novo.

### Voltar atrás

`wrangler rollback` **não** serve: a Cloudflare não volta para antes de uma mudança de Durable Objects, e o infra-cm cria o
`RateLimiter`. Publique o código antigo com o seu `projects.ts`, `api.ts` e `wrangler.jsonc` do backup, trocando
`migrations` por:

```jsonc
"migrations": [
  { "tag": "v1", "new_sqlite_classes": ["Approvals"] },
  { "tag": "v2", "new_sqlite_classes": ["RateLimiter"] },
  { "tag": "v3", "deleted_classes": ["RateLimiter"] }
]
```

Isso apaga só os contadores de limite de taxa. Para voltar ao infra-cm depois disso, acrescente ao `wrangler.jsonc` dele a
mesma `v3` e uma `v4` com `"new_sqlite_classes": ["RateLimiter"]`.

## Skills para agentes

As tools dizem **o que** o agente pode chamar. As skills de [`skills/`](skills/) dizem **quando e como**. Estão no
formato Agent Skills, em inglês, para valer em qualquer marketplace.

| Skill | Para quê |
|---|---|
| [`codemode-mcp`](skills/codemode-mcp/SKILL.md) | usar o servidor: achar o projeto, buscar antes de chamar, ler com `execute`, escrever com `execute_write`, pedir aprovação, entender os erros; referências de Dokploy, Cloudflare e Hostinger |
| [`codemode-mcp-deploy`](skills/codemode-mcp-deploy/SKILL.md) | instalar ou migrar em etapas com confirmação, sem tocar em key; traz o verificador `scripts/check-config.mjs` |

```bash
mkdir -p ~/.claude/skills && cp -r skills/codemode-mcp skills/codemode-mcp-deploy ~/.claude/skills/
npm run skills:check   # frontmatter, links, tipos de arquivo, nada parecido com credencial
npm run skills:pack    # dist/skills/<nome>.zip (precisa do comando zip)
```

## Estrutura

| Caminho | Conteúdo |
|---|---|
| `infra.config.example.json` | modelo da configuração da instalação |
| `src/config/` | validação (zod) e carga do `infra.config.json` |
| `src/providers/` | Dokploy, Cloudflare e Hostinger: prefixo, autenticação, paths, campos sensíveis, escopo |
| `src/policy/` | classificação, recusas fixas, escopo, limite de taxa e aprovações (Durable Objects) |
| `src/core/request.ts` | a sequência de checagens de cada chamada |
| `src/mcp/` | servidor MCP (4 tools) e o código do sandbox |
| `src/events/` | webhooks do Dokploy e da Cloudflare: prova de origem, formato único, gravação |
| `src/alerts.ts` | avisos no Telegram: o que vira mensagem, fila, envio e reenvio |
| `src/history.ts`, `src/api.ts`, `src/audit.ts` | consulta do histórico, API REST só de leitura e auditoria |
| `migrations/` | tabelas do D1 |
| `src/upstream/client.ts` | chamada à API, limites, redação, moldura de texto não confiável |
| `spec/` | spec unificado, versões das fontes (`sources.json`) e o spec do Dokploy embutido |
| `scripts/` | `spec-pull`, `build-spec`, `classify` + `policy-rules`, `migrate-config`, `render-wrangler`, `deploy`, `telegram-chat`, `smoke`, `skills` |
| `ops/` | sincronização OpenBao → Secrets Store e a unit/timer systemd |
| `skills/` | skills de agente: uso e implantação |

## Limites conhecidos

- **Code Mode é experimental** e o Workers VPC está em beta; as APIs podem mudar.
- A resposta final de uma execução é cortada em ~6 mil tokens: filtre no código.
- O spec do Dokploy embutido é o da v0.30; rode `npm run spec:pull` para usar o da sua instância (a v0.32 trocou
  endpoints de monitoramento).
- Leituras de listas (por exemplo, todas as zonas da conta) não têm escopo: devolvem o que o token enxerga. Use
  tokens limitados às zonas do projeto.
- Eventos e auditoria ainda não têm limpeza automática (entra com a coleta periódica).
- Os avisos dependem do infra-cm no ar: se o Worker cair, nada avisa. Mantenha também o e-mail nos alertas da Cloudflare.
- O Dokploy não reenvia webhook: se o Worker estiver fora na hora, aquele evento se perde.
- Status como `done` vem da API e não garante que o serviço está no ar.

## Licença

MIT
