-- llm_calls, as Workus's (its migration 0033): every model call, with the provider that answered; it replaces ai_calls (2026-12-18).
-- provider: hetzner (Qwen4) | cloudflare (Workers AI's Mistral Small, also the fallback) | none (a file rejected before any model
-- call: the rejection code is the model, and it is not counted against the daily limit).
CREATE TABLE llm_calls (
  id            INTEGER PRIMARY KEY,
  task          TEXT    NOT NULL,                -- resume_parse
  provider      TEXT    NOT NULL,                -- hetzner | cloudflare | none
  model         TEXT    NOT NULL,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  latency_ms    INTEGER,
  status        TEXT    NOT NULL CHECK (status IN ('success', 'failed', 'rate_limited')),
  user_id       INTEGER,
  subject_type  TEXT,
  subject_id    INTEGER,
  created_at    TEXT    NOT NULL
);
CREATE INDEX llm_calls_user ON llm_calls (user_id, task, status, created_at);
CREATE INDEX llm_calls_created ON llm_calls (created_at);

-- ai_calls statuses: ok → success; failed and truncated → failed (a model call); no_text, unsupported, too_large, convert_failed →
-- provider none with the code as the model.
INSERT INTO llm_calls (task, provider, model, input_tokens, output_tokens, latency_ms, status, user_id, created_at)
  SELECT CASE task WHEN 'cv_parse' THEN 'resume_parse' ELSE task END,
         CASE WHEN status NOT IN ('ok', 'failed', 'truncated') THEN 'none' WHEN model LIKE 'Qwen/%' THEN 'hetzner' ELSE 'cloudflare' END,
         CASE WHEN status NOT IN ('ok', 'failed', 'truncated') THEN status ELSE model END,
         input_tokens, output_tokens, latency_ms,
         CASE status WHEN 'ok' THEN 'success' ELSE 'failed' END, user_id, created_at
    FROM ai_calls;
DROP TABLE ai_calls;
