-- CV parsing: the pending/finished result the browser polls (handed out once, kept 10 minutes) and the AI call log
-- (cost reporting and the per-user daily cap). Hand-written like 0001 and 0002 (not in the Drizzle schema).

CREATE TABLE cv_parses (
  token_hash  TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  error       TEXT,
  result_json TEXT,
  created_at  TEXT    NOT NULL,
  expires_at  TEXT    NOT NULL
);
CREATE INDEX cv_parses_user ON cv_parses (user_id);

CREATE TABLE ai_calls (
  id            INTEGER PRIMARY KEY,
  task          TEXT    NOT NULL,                -- cv_parse
  model         TEXT    NOT NULL,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  latency_ms    INTEGER,
  status        TEXT    NOT NULL,                -- ok | failed | truncated | no_text …
  user_id       INTEGER,
  created_at    TEXT    NOT NULL
);
CREATE INDEX ai_calls_user ON ai_calls (user_id, task, created_at);
