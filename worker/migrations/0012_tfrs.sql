-- Runup's copy of the FAA's TFR list (tfr.faa.gov), kept up to date by the timer (worker/tfrs.ts).
CREATE TABLE tfrs (
  id         TEXT PRIMARY KEY,   -- the FDC NOTAM number, 6/1870
  data       TEXT NOT NULL,      -- the TFR as JSON (src/lib/apiTypes.ts Tfr)
  min_lat    REAL, max_lat REAL, min_lon REAL, max_lon REAL,   -- a box around all its areas
  ends_at    INTEGER,            -- ms since 1970; NULL = no end given
  fetched_at INTEGER NOT NULL    -- when its detail was last read (ms)
);
CREATE TABLE tfr_sync (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  last_try   INTEGER,
  last_ok    INTEGER,
  last_error TEXT,
  count      INTEGER
);
