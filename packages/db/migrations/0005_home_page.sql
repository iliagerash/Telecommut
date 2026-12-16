-- The home page (D1_OPTIMIZATION_PLAN.md step 7 item 8).
-- jobs.contract_code joins contracts.code, which had no index: every joined job scanned the contracts table.
CREATE INDEX contracts_code ON contracts (code);
-- Counts cached until the job pages are next purged (lib/count-cache.ts, lib/purge.ts): the key names the count, the value is its JSON.
CREATE TABLE count_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL);
