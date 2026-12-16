-- D1_OPTIMIZATION_PLAN.md step 8: the Traffic page's D1 tables go; the Worker stamps what the admin still shows.
-- Item 1: the WAF's events stay in Cloudflare's Security Events.
DROP TABLE IF EXISTS firewall_events;
-- Item 3: the Crawlers tab reads Analytics Engine; the SEO page's Bing column and the jobs' first crawls are stamped by the Worker
-- (lib/edge/crawl-stamps.ts). The jobs already have Laravel's google_crawled/bing_crawled columns.
DROP TABLE IF EXISTS page_crawls;
DROP TABLE IF EXISTS crawler_daily;
ALTER TABLE seo_pages ADD COLUMN bing_crawled_at TEXT;
