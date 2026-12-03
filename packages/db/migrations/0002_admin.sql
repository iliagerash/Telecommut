-- The zone WAF tooling (packages/traffic/src/waf; the zone has one board, so its tables live in the board database),
-- the admin log and the SEO status. Hand-written like 0001_traffic.sql (not in the Drizzle schema).

-- Where each action writes (set up once per zone on /admin/waf).
CREATE TABLE waf_destinations (
  zone             TEXT    NOT NULL,              -- zone name, e.g. ujob.uk
  action           TEXT    NOT NULL,              -- challenge-ip | challenge-asn | challenge-ua | block-ip | block-asn | block-ua
  ruleset_id       TEXT    NOT NULL,
  rule_id          TEXT    NOT NULL,
  rule_name        TEXT    NOT NULL DEFAULT '',
  clause           INTEGER,                       -- the set clause to add to (ip, asn); NULL: append a clause (ua)
  updated_by       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL,
  PRIMARY KEY (zone, action)
);

-- Metadata of the entries the tool added. The rule text stays the source of
-- truth; entries found in the rules without a row here show as "legacy".
CREATE TABLE waf_entries (
  id           INTEGER PRIMARY KEY,
  zone         TEXT    NOT NULL,
  value        TEXT    NOT NULL,                  -- 203.0.113.0/24, 16509, a UA substring
  kind         TEXT    NOT NULL CHECK (kind IN ('ip', 'cidr', 'asn', 'ua')),
  action       TEXT    NOT NULL,                  -- the destination action, or 'cloud-bots'
  destination  TEXT    NOT NULL,                  -- rule name, or "$cloud_bots"
  ruleset_id   TEXT,
  rule_id      TEXT,
  snapshot_id  INTEGER,
  list_id      TEXT,
  list_item_id TEXT,
  actor        TEXT    NOT NULL,                  -- admin email
  board        TEXT    NOT NULL,                  -- the board it was done from
  reason       TEXT,
  expires_at   TEXT,
  status       TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reverted', 'expired')),
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL
);
CREATE INDEX waf_entries_zone ON waf_entries (zone, status, value);
CREATE INDEX waf_entries_expiry ON waf_entries (status, expires_at);

-- Every rule write: the expression before and after, for preview and rollback.
CREATE TABLE waf_snapshots (
  id             INTEGER PRIMARY KEY,
  zone           TEXT    NOT NULL,
  ruleset_id     TEXT    NOT NULL,
  rule_id        TEXT    NOT NULL,
  rule_name      TEXT    NOT NULL DEFAULT '',
  before         TEXT    NOT NULL,
  after          TEXT    NOT NULL,
  summary        TEXT    NOT NULL,
  target         TEXT    NOT NULL DEFAULT 'rule',
  entry_id       INTEGER,
  actor          TEXT    NOT NULL,
  board          TEXT    NOT NULL,
  created_at     TEXT    NOT NULL,
  rolled_back_at TEXT
);
CREATE INDEX waf_snapshots_rule ON waf_snapshots (zone, rule_id, created_at);

CREATE INDEX waf_entries_snapshot ON waf_entries (snapshot_id);

-- A copy of the $cloud_bots list (the API returns 500 items per request, in sequence): refreshed every 6 hours and on every change.
CREATE TABLE waf_list_cache (
  account_id TEXT NOT NULL,
  list_name  TEXT NOT NULL,
  list_id    TEXT,
  items      TEXT NOT NULL,              -- JSON [{ id, ip, comment }]
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (account_id, list_name)
);

-- What an admin did in /admin (bans, approvals, rules, WAF writes).
CREATE TABLE admin_actions (
  id          INTEGER PRIMARY KEY,
  admin_email TEXT    NOT NULL,
  action      TEXT    NOT NULL,
  target      TEXT    NOT NULL,
  detail      TEXT,
  created_at  TEXT    NOT NULL
);
CREATE INDEX admin_actions_created ON admin_actions (created_at);

-- Search status of the pages /admin/seo watches (what Google reports, from the Search Console URL Inspection API, nightly).
-- Bing's last crawl comes from page_crawls (our request log).
CREATE TABLE seo_pages (
  path              TEXT PRIMARY KEY,
  google_state      TEXT,
  google_verdict    TEXT,
  google_crawled_at TEXT,
  google_link       TEXT,
  google_checked_at TEXT,
  google_error      TEXT
);
CREATE INDEX seo_pages_google ON seo_pages (google_checked_at);
