---
name: codemode-mcp-deploy
description: Set up, migrate and deploy infra-cm, the open-source remote Code Mode MCP server (search, execute, execute_write, approve) on a Cloudflare Worker behind Cloudflare Access that puts Dokploy, the Cloudflare API and Hostinger VPS/DNS behind one policy, with per-project keys synced from OpenBao to the Secrets Store, scope checks, fixed refusals and approval for destructive calls. Use when the user wants to install infra-cm, migrate an older dokploy-cm / mcp-codemode-cloudflare deployment, add a Dokploy, Cloudflare or Hostinger project, or configure, check or deploy this repository.
license: MIT
compatibility: Needs Node 22.18+, the wrangler CLI logged in to a Cloudflare account on the Workers Paid plan, and a domain on Cloudflare. For key sync, an OpenBao (or Vault) instance with the bao CLI, jq and curl. Works best in a shell-capable agent with the repository checked out.
metadata:
  version: "2.1.0"
  source: https://github.com/Thedocwhocode/mcp-codemode-cloudflare
---

# Deploy infra-cm

infra-cm turns three APIs into one remote MCP server with four tools:

- `search` reads a merged OpenAPI spec (Dokploy, Cloudflare, Hostinger; prefixes `/dokploy`, `/cf`, `/hostinger`).
- `execute` runs agent-written JavaScript in a sandbox with no network and may only **read**.
- `execute_write` may also write; destructive calls become one-time approval plans.
- `approve` runs one plan the user approved.

The Worker validates every request (project, provider, path, fixed refusals, policy, scope, rate limit) and injects the key. The agent never sees a key.

Go one stage at a time. Do not move on until the current stage is done.

## Ground rules

- **Never handle a secret.** Keys live in OpenBao and reach the Secrets Store through `ops/openbao-sync.sh`, or are typed by the user at the `wrangler secrets-store secret create` prompt. Never ask the user to paste a key into the chat, never write one to a file.
- **No deploy or account change without a yes.** Before `npm run deploy`, `secrets-store … create`, `vpc service create` or any Zero Trust change, say what will happen and wait.
- **Installation files stay out of git**: `infra.config.json`, `wrangler.local.jsonc`, `spec/raw/`. The repository's `wrangler.jsonc` is only a template.
- **Fail closed.** When unsure how to classify an operation, leave it `destructive`.
- **Use the repository's tools.** Run `npm ci` once; `npx wrangler` then uses the version pinned in `package-lock.json`.

## Stage 1: Inputs

Ask for what you do not have yet:

1. Which providers: Dokploy (URL; public or private behind a Tunnel), Cloudflare (account ID, zone IDs), Hostinger (VPS IDs, domains with DNS at Hostinger).
2. The projects: an alias `provider:name`, `readonly` or `readwrite`, a one-line description, and the scope IDs.
3. The MCP hostname (for example `mcp.example.com`) and the emails allowed in.
4. Whether keys come from OpenBao (recommended) or are typed at the wrangler prompt.

## Stage 2: `infra.config.json`

- **New install:** `cp infra.config.example.json infra.config.json` and fill it in.
- **Migrating an old dokploy-cm:** before updating the checkout, copy the old `src/config/projects.ts`, `src/config/api.ts` and `wrangler.jsonc` to a backup folder. Then update the code and run `npm run config:migrate <backup-folder>`. It keeps the Worker name, so the deploy replaces the old server in place.

Create the history database (events and audit). With the user's yes, `npx wrangler d1 create infra-cm`, then copy `database_id` into `deploy.d1DatabaseId`. `npm run deploy` applies the migrations.

Per project: `keyBinding` (UPPER_SNAKE), optional `secretName` (name in OpenBao and the Secrets Store), `mode`, `description`, `scope`.

- Dokploy: create a **scoped key per project** in Dokploy v0.32 (Custom, limited to the project) plus one read-only key; no `scope` needed.
- Cloudflare: `scope.account_id` and `scope.zone_id`. Prefer a token restricted to those zones, read-only unless the project is `readwrite`.
- Hostinger: `scope.virtualMachineId` and `scope.domain`. The token has the power of the whole account; the Worker's scope is the only limit.

## Stage 3: Spec and policy

```bash
npm run spec:pull          # Cloudflare + Hostinger + your Dokploy (asks URL and key, key not echoed)
npm run spec:build         # merged, trimmed spec (fails above 1.5 MB)
npm run spec:classify      # policy/classification.json
```

Show the user the class counts per provider and the `write` entries outside Dokploy. Anything that deletes, stops, changes DNS, Access, credentials or costs money must stay `destructive` (rules in `scripts/policy-rules.mjs`; fixed refusals in `src/policy/deny.ts`).

## Stage 4: Keys

With OpenBao (recommended):

1. The user stores each key in OpenBao at `secret/infra-cm/<secretName>` (field `value`), plus a Cloudflare token with only **Secrets Store Write** at `secret/infra-cm/cf_secrets_store_write`.
2. On the OpenBao VM: `INFRA_CONFIG=/path/infra.config.json ops/openbao-sync.sh --dry-run`, then without `--dry-run`. It prints names only.
3. Optional: install `ops/infra-cm-sync.service` and `.timer` (daily sync, dedicated `infra-cm` user).

Without OpenBao: with the user's yes, `npx wrangler secrets-store secret create <STORE_ID> --name <secretName> --scopes workers --remote` per key; the user types the value at the prompt.

## Stage 5: Cloudflare Access (the user does this in the dashboard)

1. Zero Trust → Access → Applications → Self-hosted, domain = the MCP hostname.
2. Policy Allow with the user's emails. Turn on **Managed OAuth**.
3. Copy the **AUD tag** and the team domain into `deploy.accessAud` and `deploy.accessTeamDomain`.

## Stage 6: Private Dokploy only (Tunnel + Workers VPC)

1. A Cloudflare Tunnel with **no public hostname**, `cloudflared` on the Dokploy server (`infra/cloudflared.service`; token in a `0600` file).
2. With the user's yes: `npx wrangler vpc service create <name> --type http --tunnel-id <TUNNEL_ID> --ipv4 127.0.0.1 --http-port <PORT>`.
3. Put the service ID in `deploy.dokployVpcServiceId`.

## Stage 7: Render, check, test, deploy

```bash
npm run config:render                                         # writes wrangler.local.jsonc
node <this-skill-folder>/scripts/check-config.mjs .           # local files only, no network
npm run typecheck && npm test
```

Fix every `FAIL`, explain every `WARN`. All tests must pass; never skip or delete a test.

With the user's yes: `npm run deploy`. Then `curl -i https://<mcp-hostname>/mcp` must answer 401 from Access (or a redirect to its login). A 200 or a 403 from the Worker means Access is not in front of it: stop and fix that.

## Stage 8: Connect the agent

```bash
claude mcp add --scope user --transport http infra-cm https://<mcp-hostname>/mcp
claude mcp login infra-cm
```

Migrating: first `claude mcp remove dokploy-cm` (the old name), so only one server does the job. Suggest allowing `search` and `execute` without prompts, and never auto-allowing `execute_write` or `approve`.

Check with a read-only task across providers, for example "list my Dokploy apps and the DNS records of zone X". Workers Logs show one `audit` line per call, and `/infra/audit` returns the same lines.

## Stage 9 (optional): Webhooks

Off by default. They record builds, backups and Cloudflare alerts, which the agent reads at `/infra/events`.

1. In `infra.config.json`: `"events": { "dokploy": true, "cloudflare": true }`.
2. The user creates the secrets `events_dokploy` and `events_cloudflare` (long random values), like the keys in stage 4.
3. The user creates an Access service token for Dokploy with a **Service Auth** policy, and adds its Client ID to `services` with `["events:dokploy"]`. A service token never reaches `/mcp`.
4. In the Access application, Destinations → Public path overrides: **only** `/events/cloudflare`.
5. Render, check, and deploy with the user's yes.
6. The user fills in the Dokploy Custom notification (`/events/dokploy`; headers `CF-Access-Client-Id`, `CF-Access-Client-Secret`, `X-Infra-Secret`) and the Cloudflare webhook destination (`/events/cloudflare` plus its secret), then presses the test buttons. Never ask to see those values.

### Telegram alerts (needs the webhooks)

Outbound only: the bot reads no messages and approves nothing. Failures, recoveries and every Cloudflare alert become a message; routine successes do not.

1. The user creates a bot with **@BotFather**, and sends it any message. Never ask to see the token.
2. The user runs `npm run telegram:chat` in their own terminal: it asks for the token without echo and writes `telegram.chatId` to `infra.config.json`.
3. Only then the user stores the token as the secret `telegram_bot_token`: `openbao-sync.sh` copies it only when `telegram` is in the config.
4. Render, check, and deploy with the user's yes. Then the Dokploy test button should produce a message. If not, look in Workers Logs for `"falha":"telegram"`: status 401 is a wrong token, 403 a blocked bot, 400 a wrong chat ID.

If the companion skill **codemode-mcp** is installed, the agent follows search → execute → execute_write → approve by itself.

## Costs to mention

- Workers Paid is $5 a month. Each `search`, `execute` or `execute_write` creates one Dynamic Worker (the spec is embedded in its code).
- Dynamic Workers: 1,000 unique per month included, then about $0.002 each. Prices change: send the user to the Cloudflare pricing pages.
