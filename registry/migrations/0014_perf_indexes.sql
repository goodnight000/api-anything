-- The fingerprint a version answers: whether a key's claim is answered yet reads versions by claim, and
-- only an upload answering a claim has one.
CREATE INDEX IF NOT EXISTS versions_claim ON versions (claim) WHERE claim IS NOT NULL;
-- Recent uploads by uploader and status (the public stats), read from the index alone.
CREATE INDEX IF NOT EXISTS versions_created_uploader_status ON versions (created_at, uploader, status);
-- The installs that claimed or reported an interface lately, counted for the public stats.
CREATE INDEX IF NOT EXISTS claims_at_key ON claims (at, key);
CREATE INDEX IF NOT EXISTS interface_reports_at_key ON interface_reports (at, key);
-- A signed read's own versions in review, ranked beside what every caller is served (catalog.ts).
CREATE INDEX IF NOT EXISTS versions_review_uploader ON versions (uploader, site) WHERE status = 'review';
