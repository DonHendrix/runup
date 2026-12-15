-- Desktop-only settings: AI provider and key, where NOTAMs come from, the first-start notice.
-- Kept only on this PC and never put in a backup file.
CREATE TABLE IF NOT EXISTS desktop_prefs (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
