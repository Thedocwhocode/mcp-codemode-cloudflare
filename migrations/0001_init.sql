-- Memória do infra-cm: o que aconteceu (events) e quem fez o quê (audit).
-- Datas em ISO 8601 UTC (toISOString), que ordenam como texto.
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recebido_em TEXT NOT NULL,
  ocorrido_em TEXT NOT NULL,
  fonte TEXT NOT NULL,          -- dokploy | cloudflare
  projeto TEXT,                 -- alias "provedor:nome", ou NULL se não casou com nenhum projeto
  tipo TEXT NOT NULL,           -- build, database-backup, tunnel_health_event…
  estado TEXT NOT NULL CHECK (estado IN ('firing', 'resolved', 'info')),
  gravidade TEXT NOT NULL CHECK (gravidade IN ('erro', 'aviso', 'info')),
  alvo TEXT,                    -- aplicação, banco ou servidor
  fingerprint TEXT NOT NULL,    -- SHA-256 do que identifica o problema
  titulo TEXT NOT NULL,         -- texto externo, cortado
  texto TEXT NOT NULL,          -- texto externo, cortado
  link TEXT,
  dedupe_key TEXT NOT NULL UNIQUE
);
CREATE INDEX events_projeto ON events (projeto, id);
CREATE INDEX events_fingerprint ON events (fingerprint, id);
CREATE INDEX events_estado ON events (estado, id);

-- Só campos da lista permitida (src/audit.ts): nunca argumentos nem respostas.
CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  usuario TEXT NOT NULL,
  tool TEXT NOT NULL,
  execucao TEXT,
  projeto TEXT,
  op TEXT,
  classe TEXT,
  status TEXT NOT NULL,
  motivo TEXT,
  ms INTEGER
);
CREATE INDEX audit_projeto ON audit (projeto, id);
CREATE INDEX audit_status ON audit (status, id);
