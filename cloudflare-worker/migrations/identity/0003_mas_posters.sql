-- MAS V6 poster studio workflow: one row per composed poster, driving the
-- approval workflow (pending_approval -> approved -> released / rejected),
-- AssetID registration, Media Locker archival and the per-identity cooldown.

CREATE TABLE IF NOT EXISTS mas_posters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  poster_uid TEXT NOT NULL UNIQUE,
  identity_ref TEXT NOT NULL,          -- email (or handle) of the verified identity
  identity_name TEXT NOT NULL DEFAULT '',
  scene_id TEXT NOT NULL,
  pose_id TEXT NOT NULL,
  platforms TEXT NOT NULL DEFAULT '[]', -- JSON array of PlatformId
  prompt TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  degraded TEXT,                        -- set when Imagine fell back to text-to-image
  status TEXT NOT NULL DEFAULT 'pending_approval', -- pending_approval | approved | rejected | released
  serial TEXT NOT NULL,                 -- OIMO-<SCENE>-<6 hex>, printed on the poster frame
  asset_id TEXT,                        -- AssetID registry id (set at release)
  verification_url TEXT,
  sha256 TEXT,
  r2_raw_key TEXT NOT NULL,
  r2_poster_key TEXT NOT NULL,
  r2_qr_key TEXT NOT NULL,
  locker_key TEXT,                      -- R2 locker prefix (set at release)
  cooldown_until TEXT,                  -- next allowed compose time for identity_ref
  approval_note TEXT,
  approved_at TEXT,
  released_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_mas_posters_identity ON mas_posters(identity_ref);
CREATE INDEX IF NOT EXISTS idx_mas_posters_status ON mas_posters(status);
