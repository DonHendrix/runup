-- Runup's own copy of the FAA's NOTAMs, shared by everyone (NOTAMs are public).
-- Kept up to date by the timer in worker/notamSync.ts; briefings read only this.

-- The old 10-minute per-airport cache is no longer used.
DROP TABLE IF EXISTS notam_cache;

CREATE TABLE notams (
  env TEXT NOT NULL,            -- 'test' or 'production'
  gen INTEGER NOT NULL,         -- which daily download this row belongs to
  id TEXT NOT NULL,             -- the FAA's NOTAM id, e.g. NMS_ID_1757609538792382
  location TEXT,                -- e.g. 'HOU'
  icao_location TEXT,           -- e.g. 'KHOU'
  ends_at INTEGER,              -- milliseconds since 1970; NULL = permanent
  data TEXT NOT NULL,           -- the NOTAM as JSON
  PRIMARY KEY (env, gen, id)
);
CREATE INDEX notams_by_icao ON notams (env, gen, icao_location);
CREATE INDEX notams_by_location ON notams (env, gen, location);

-- One row per FAA environment: how up to date the copy is.
CREATE TABLE notam_sync (
  env TEXT PRIMARY KEY,
  gen INTEGER NOT NULL DEFAULT 0,  -- the download briefings read; 0 = none yet
  fresh_at INTEGER,                -- the copy is up to date as of this time (ms)
  full_at INTEGER,                 -- the last daily download that finished
  full_tried_at INTEGER,           -- the last daily download attempt (the FAA allows one a day)
  delta_from TEXT,                 -- where the next "what changed" update starts (FAA time format)
  delta_at INTEGER,                -- the last update attempt
  busy_until INTEGER,              -- a download or update is running until about then
  count INTEGER,                   -- NOTAMs in the copy after the last download
  last_error TEXT,
  last_error_at INTEGER,
  note TEXT                        -- anything worth knowing about the last download
);
