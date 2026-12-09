-- What installs counted each UTC day, for the public stats (GET /v1/stats): a write that passed the
-- allowWrites gate, a write refused for want of it, a learn_site that picked a request that is no read.
-- A name and a count: no key, no network, no site, no op.
CREATE TABLE events (
  day TEXT NOT NULL,
  name TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, name)
);
