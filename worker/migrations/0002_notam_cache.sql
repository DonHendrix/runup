-- NOTAMs fetched from the FAA, kept for a few minutes so one briefing asks once per airport.
-- Shared by everyone (NOTAMs are public), so no owner column.
CREATE TABLE notam_cache (
  env TEXT NOT NULL,          -- 'test' or 'production'
  icao TEXT NOT NULL,
  fetched_at INTEGER NOT NULL, -- milliseconds since 1970
  data TEXT NOT NULL,          -- JSON list of NOTAMs
  PRIMARY KEY (env, icao)
);
