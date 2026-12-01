-- Already applied to D1 "cctv-db". Kept for reference / a fresh database.
CREATE TABLE IF NOT EXISTS cameras (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  brand TEXT NOT NULL,
  stream_name TEXT NOT NULL,      -- go2rtc stream name (home/go2rtc.yaml)
  has_ptz INTEGER NOT NULL DEFAULT 0,
  has_talk INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO cameras (id, name, brand, stream_name, has_ptz, has_talk)
VALUES ('c301-1', 'Xiaomi C301', 'xiaomi', 'c301', 1, 1);
