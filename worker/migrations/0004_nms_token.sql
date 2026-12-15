-- The FAA sign-in (a bearer token that lasts 30 minutes), shared by every timer run
-- and briefing so Runup signs in about twice an hour instead of on every run.
-- It is short-lived and only works for reading NOTAMs; the FAA key and secret stay in Worker secrets.
CREATE TABLE nms_token (
  key TEXT PRIMARY KEY,   -- the FAA address (test or production)
  value TEXT NOT NULL,
  until INTEGER NOT NULL  -- milliseconds since 1970
);
