-- Where airspace NOTAMs (TFRs, drone areas, parachute jumping...) are, so a briefing
-- can show the ones along its route (worker/notamShapes.ts).
ALTER TABLE notams ADD COLUMN shape TEXT;     -- JSON circle or polygon; NULL = not an airspace NOTAM, or no position given
ALTER TABLE notams ADD COLUMN min_lat REAL;   -- a box around the shape, for a quick first search
ALTER TABLE notams ADD COLUMN max_lat REAL;
ALTER TABLE notams ADD COLUMN min_lon REAL;
ALTER TABLE notams ADD COLUMN max_lon REAL;
CREATE INDEX notams_by_place ON notams (env, gen, min_lat) WHERE shape IS NOT NULL;

-- Which version of the copy is stored; a newer version of Runup downloads a fresh copy.
ALTER TABLE notam_sync ADD COLUMN format INTEGER NOT NULL DEFAULT 0;
