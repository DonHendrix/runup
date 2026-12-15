-- Your aircraft, loadings, checklist, settings, saved briefings and POH imports.
-- Everything on this PC belongs to one person, so `owner` is always 'local'.
-- IF NOT EXISTS: copies of Runup that already have these tables keep them as they are.

CREATE TABLE IF NOT EXISTS aircraft (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  tail_number TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (owner, id)
);

CREATE TABLE IF NOT EXISTS loadings (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  aircraft_id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  aircraft_owner TEXT,
  PRIMARY KEY (owner, id)
);

-- The loading on the W&B tab, one per aircraft.
CREATE TABLE IF NOT EXISTS working_loadings (
  owner TEXT NOT NULL,
  aircraft_owner TEXT NOT NULL,
  aircraft_id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner, aircraft_owner, aircraft_id)
);

CREATE TABLE IF NOT EXISTS checklist (
  owner TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Personal minimums, distance margin, route NOTAM distance, theme.
CREATE TABLE IF NOT EXISTS user_settings (
  owner TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS briefings (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  route TEXT NOT NULL,       -- "KMSY → KTYR"
  level TEXT NOT NULL,       -- GO / CAUTION / NO-GO / INCOMPLETE
  tail_number TEXT,
  decision TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,        -- the full snapshot
  PRIMARY KEY (owner, id)
);
CREATE INDEX IF NOT EXISTS briefings_newest ON briefings (owner, created_at DESC);

-- A POH import waiting for you to check it. Nothing here is used by the calculators:
-- only sections you mark Verified are copied into the aircraft profile.
CREATE TABLE IF NOT EXISTS poh_imports (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  aircraft_id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  aircraft_owner TEXT,
  PRIMARY KEY (owner, id)
);
CREATE INDEX IF NOT EXISTS poh_imports_aircraft ON poh_imports (owner, aircraft_id);

-- Tables older copies of Runup made that are no longer used.
DROP TABLE IF EXISTS app_users;
DROP TABLE IF EXISTS invites;
DROP TABLE IF EXISTS aircraft_shares;
DROP TABLE IF EXISTS aircraft_changes;
DROP TABLE IF EXISTS fuel_prices;
DROP TABLE IF EXISTS ai_usage;
