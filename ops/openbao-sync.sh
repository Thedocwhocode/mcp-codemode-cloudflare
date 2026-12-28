#!/usr/bin/env bash
# Copia as keys do infra-cm do OpenBao (fonte da verdade) para o Cloudflare Secrets Store (cópia que o
# Worker lê). Roda na VM do OpenBao, só com conexões de saída. Nunca imprime valores.
#
# Uso:  ops/openbao-sync.sh [--dry-run]
# Ambiente (ex.: /etc/infra-cm/sync.env, lido pela unit systemd):
#   INFRA_CONFIG       caminho do infra.config.json             (padrão: ./infra.config.json)
#   BAO_ADDR           endereço do OpenBao                       (ex.: https://127.0.0.1:8200)
#   BAO_TOKEN          token com leitura em secret/infra-cm/*    (ou BAO_ROLE_ID + BAO_SECRET_ID_FILE: AppRole)
#   BAO_MOUNT          mount KV v2                               (padrão: secret)
#   BAO_PREFIX         pasta das keys                            (padrão: infra-cm)
# A key de cada projeto fica em <mount>/<prefix>/<secretName> no campo "value". O token Cloudflare com
# "Secrets Store Write" fica em <mount>/<prefix>/cf_secrets_store_write.
set -euo pipefail

DRY_RUN=0
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=1
CONFIG="${INFRA_CONFIG:-./infra.config.json}"
MOUNT="${BAO_MOUNT:-secret}"
PREFIX="${BAO_PREFIX:-infra-cm}"
API="https://api.cloudflare.com/client/v4"

for bin in bao jq curl; do command -v "$bin" >/dev/null || { echo "falta o comando: $bin" >&2; exit 1; }; done
[[ -r "$CONFIG" ]] || { echo "não li $CONFIG (defina INFRA_CONFIG)" >&2; exit 1; }

ACCOUNT_ID=$(jq -r '.deploy.accountId // empty' "$CONFIG")
STORE_ID=$(jq -r '.deploy.secretsStoreId // empty' "$CONFIG")
[[ -n "$ACCOUNT_ID" && -n "$STORE_ID" ]] || { echo "infra.config.json: faltam deploy.accountId e/ou deploy.secretsStoreId" >&2; exit 1; }

if [[ -z "${BAO_TOKEN:-}" && -n "${BAO_ROLE_ID:-}" && -r "${BAO_SECRET_ID_FILE:-}" ]]; then
  BAO_TOKEN=$(bao write -field=token auth/approle/login role_id="$BAO_ROLE_ID" secret_id=@"$BAO_SECRET_ID_FILE")
  export BAO_TOKEN
fi
[[ -n "${BAO_TOKEN:-}" ]] || { echo "sem credencial do OpenBao (BAO_TOKEN ou AppRole)" >&2; exit 1; }

kv() { bao kv get -mount="$MOUNT" -field=value "$PREFIX/$1"; }

CF_TOKEN=$(kv cf_secrets_store_write) || { echo "não li $MOUNT/$PREFIX/cf_secrets_store_write" >&2; exit 1; }

# Arquivos temporários só para o dono, apagados na saída: o valor nunca vai para argv nem para o log.
umask 077
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
printf 'Authorization: Bearer %s\n' "$CF_TOKEN" > "$TMP/auth"
unset CF_TOKEN

cf() { curl -sS --fail-with-body --connect-timeout 10 --max-time 60 -H @"$TMP/auth" -H 'content-type: application/json' "$@"; }

# Lista os segredos atuais do store (nome → id).
cf "$API/accounts/$ACCOUNT_ID/secrets_store/stores/$STORE_ID/secrets?per_page=100" > "$TMP/list"
jq -e '.success == true' "$TMP/list" >/dev/null || { echo "Cloudflare recusou a listagem do Secrets Store" >&2; exit 1; }

mapfile -t NAMES < <(jq -r '(.projects[] | (.secretName // (.keyBinding | ascii_downcase))),
  (.events // {} | to_entries[] | select(.value == true) | "events_" + .key),
  (if .telegram then "telegram_bot_token" else empty end)' "$CONFIG" | sort -u)
changed=0
failed=()
for name in "${NAMES[@]}"; do
  id=$(jq -r --arg n "$name" '.result[] | select(.name == $n) | .id' "$TMP/list")
  if (( DRY_RUN )); then
    if [[ -n "$id" ]]; then echo "$name: atualizaria (valor não mostrado)"; else echo "$name: criaria (valor não mostrado)"; fi
    continue
  fi
  # Falha de leitura (ausente, sem permissão, OpenBao fora) não interrompe as outras keys, mas a saída
  # final é erro: o segredo desse projeto não foi sincronizado. A mensagem do bao não traz valores.
  if ! kv "$name" > "$TMP/value" 2> "$TMP/err"; then
    echo "$name: NÃO sincronizado; falha ao ler $MOUNT/$PREFIX/$name: $(head -c 200 "$TMP/err" | tr '\n' ' ')" >&2
    failed+=("$name")
    continue
  fi
  if [[ -n "$id" ]]; then
    jq -Rs '{value: ., scopes: ["workers"]}' < "$TMP/value" > "$TMP/body"
    if cf -X PATCH "$API/accounts/$ACCOUNT_ID/secrets_store/stores/$STORE_ID/secrets/$id" --data @"$TMP/body" > /dev/null; then
      echo "$name: atualizado"; changed=$((changed + 1))
    else
      echo "$name: NÃO sincronizado; a Cloudflare recusou a atualização" >&2
      failed+=("$name")
    fi
  else
    jq -Rs --arg n "$name" '[{name: $n, value: ., scopes: ["workers"], comment: "infra-cm (OpenBao)"}]' < "$TMP/value" > "$TMP/body"
    if cf -X POST "$API/accounts/$ACCOUNT_ID/secrets_store/stores/$STORE_ID/secrets" --data @"$TMP/body" > /dev/null; then
      echo "$name: criado"; changed=$((changed + 1))
    else
      echo "$name: NÃO sincronizado; a Cloudflare recusou a criação" >&2
      failed+=("$name")
    fi
  fi
  : > "$TMP/value"; : > "$TMP/body"
done
if (( DRY_RUN )); then echo "dry-run: nada foi gravado"; exit 0; fi
echo "sincronizados: $changed"
if (( ${#failed[@]} )); then
  echo "falharam ${#failed[@]}: ${failed[*]}" >&2
  exit 1
fi
