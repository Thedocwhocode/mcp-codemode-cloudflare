-- Fila de avisos do Telegram: uma linha por evento que merece mensagem, gravada junto com o evento.
CREATE TABLE avisos (
  event_id INTEGER PRIMARY KEY REFERENCES events (id) ON DELETE CASCADE,
  proxima_em TEXT NOT NULL,     -- quando pode ser (re)enviado
  tentativas INTEGER NOT NULL DEFAULT 0,
  enviado_em TEXT,              -- NULL enquanto o Telegram não confirmou
  pausa_ate TEXT                -- resposta 429: até aqui, nenhum aviso sai (nem os novos)
);
CREATE INDEX avisos_pendentes ON avisos (proxima_em) WHERE enviado_em IS NULL;
CREATE INDEX avisos_pausa ON avisos (pausa_ate) WHERE pausa_ate IS NOT NULL;
