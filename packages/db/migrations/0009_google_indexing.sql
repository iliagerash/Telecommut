-- Google's Indexing API (SEO_AIO_PLAN.md step 11): when a job was sent to Google as URL_UPDATED (ops/google-indexing.mjs through
-- /internal/indexing), so no job is sent twice. Read only by the day's choice, which also needs google_crawled_at empty.
ALTER TABLE jobs ADD COLUMN google_submitted_at INTEGER;
