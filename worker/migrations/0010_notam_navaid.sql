-- Airspace NOTAMs that say where they are only as a distance from a navaid
-- ("3NM RADIUS OF ACT VOR", "PJE 12NM NW VGC"), so a briefing can place them once it
-- knows where that navaid is (worker/notamShapes.ts navaidRef). Filled as NOTAMs are saved:
-- new ones right away, the rest at the next daily download.
ALTER TABLE notams ADD COLUMN navaid TEXT;   -- the navaid's id, e.g. 'ACT'; NULL = not this kind
ALTER TABLE notams ADD COLUMN nav_ref TEXT;  -- JSON: bearing, distance and radius from it
CREATE INDEX notams_by_navaid ON notams (env, gen, navaid) WHERE navaid IS NOT NULL;
