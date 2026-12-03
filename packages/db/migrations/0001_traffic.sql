-- Traffic: the ad gate's own rules and state, crawler and firewall rollups, the crawl log per page
-- (packages/traffic; copied from the other boards, JBP §7, §8, §10). Dates are ISO text (UTC), as there.

CREATE TABLE traffic_rules (
  id         INTEGER PRIMARY KEY,
  kind       TEXT    NOT NULL CHECK (kind IN ('ip', 'cidr', 'asn', 'ua')),
  value      TEXT    NOT NULL,                  -- "203.0.113.7", "203.0.113.0/24", "16509", a UA substring
  -- no-ads: never ads; allow-no-ads: tolerated (e.g. an aggregator), no ads, hidden from suspects;
  -- good: hidden from suspects (a known good actor), ads as usual.
  action     TEXT    NOT NULL CHECK (action IN ('no-ads', 'allow-no-ads', 'good')),
  note       TEXT,
  expires_at TEXT,                              -- NULL = no expiry
  created_by TEXT    NOT NULL,                  -- admin email
  created_at TEXT    NOT NULL,
  UNIQUE (kind, value)
);

CREATE TABLE traffic_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Crawler requests per day and host (a rerun of a day's rollup replaces that day's rows).
CREATE TABLE crawler_daily (
  day      TEXT    NOT NULL,                      -- YYYY-MM-DD (UTC)
  host     TEXT    NOT NULL,
  crawler  TEXT    NOT NULL,                      -- "Bingbot", "ClaudeBot", "AI Crawler (unnamed)", "Other bots"
  category TEXT    NOT NULL DEFAULT '',           -- Cloudflare verifiedBotCategory, if verified
  requests INTEGER NOT NULL,                      -- served (not blocked)
  blocked  INTEGER NOT NULL DEFAULT 0,            -- answered 403 at the edge
  PRIMARY KEY (day, host, crawler)
);

-- Verified crawlers' last visit per page (Bingbot and Googlebot hits only when Cloudflare verified them).
CREATE TABLE page_crawls (
  path        TEXT    NOT NULL,
  bot         TEXT    NOT NULL,
  last_at     TEXT    NOT NULL,
  last_status INTEGER NOT NULL,
  hits_7d     INTEGER NOT NULL DEFAULT 0,
  hits_30d    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (path, bot)
);
CREATE INDEX page_crawls_bot ON page_crawls (bot, last_at);

-- What the zone's firewall did (Cloudflare GraphQL, rolled up every 6 hours).
CREATE TABLE firewall_events (
  ray     TEXT    NOT NULL,
  rule_id TEXT    NOT NULL,
  source  TEXT    NOT NULL,                     -- firewallCustom | bic | firewallManaged | …
  at      TEXT    NOT NULL,                     -- ISO UTC, second resolution
  ip      TEXT    NOT NULL,
  asn     INTEGER,
  country TEXT    NOT NULL DEFAULT '',
  host    TEXT    NOT NULL,
  path    TEXT    NOT NULL DEFAULT '',
  ua      TEXT    NOT NULL DEFAULT '',
  action  TEXT    NOT NULL,                     -- block | challenge | managed_challenge | …
  status  INTEGER,
  PRIMARY KEY (ray, rule_id, source)
);
CREATE INDEX firewall_events_at  ON firewall_events (at);
CREATE INDEX firewall_events_ip  ON firewall_events (ip, at);
CREATE INDEX firewall_events_asn ON firewall_events (asn, at);
