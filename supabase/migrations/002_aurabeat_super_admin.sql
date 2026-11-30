-- AuraBeat Super Admin Panel Schema (Modules 1-10 + RBAC + Audit Logs)
-- Compatible with PostgreSQL / Supabase

CREATE TABLE IF NOT EXISTS aurabeat_admins (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'SUPPORT'
    CHECK (role IN ('SUPER_ADMIN', 'ADMIN', 'EDITOR', 'SUPPORT')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended')),
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_aurabeat_admins_username ON aurabeat_admins (LOWER(username));

CREATE TABLE IF NOT EXISTS aurabeat_admin_sessions (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL REFERENCES aurabeat_admins(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  ip_address TEXT NOT NULL DEFAULT 'unknown',
  user_agent TEXT NOT NULL DEFAULT 'unknown',
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_aurabeat_admin_sessions_admin ON aurabeat_admin_sessions (admin_id);

CREATE TABLE IF NOT EXISTS aurabeat_admin_audit_logs (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  admin_username TEXT NOT NULL,
  role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail TEXT,
  ip_address TEXT NOT NULL DEFAULT 'unknown',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_aurabeat_audit_created ON aurabeat_admin_audit_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS aurabeat_music_catalog (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  album TEXT NOT NULL DEFAULT '',
  genre TEXT NOT NULL DEFAULT '',
  duration INTEGER,
  artwork_url TEXT,
  provider TEXT NOT NULL DEFAULT 'unknown',
  is_valid BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_aurabeat_catalog_title ON aurabeat_music_catalog (LOWER(title));

CREATE TABLE IF NOT EXISTS aurabeat_feedback_tickets (
  id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'feedback'
    CHECK (category IN ('bug', 'feature', 'complaint', 'feedback')),
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'New'
    CHECK (status IN ('New', 'Under Review', 'In Progress', 'Resolved', 'Closed')),
  assigned_to TEXT,
  internal_notes TEXT NOT NULL DEFAULT '',
  response_text TEXT NOT NULL DEFAULT '',
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_aurabeat_feedback_status ON aurabeat_feedback_tickets (status);

CREATE TABLE IF NOT EXISTS aurabeat_app_config_versions (
  version INTEGER PRIMARY KEY,
  config_json JSONB NOT NULL,
  published_by TEXT NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS aurabeat_backups (
  id TEXT PRIMARY KEY,
  schedule_type TEXT NOT NULL DEFAULT 'manual'
    CHECK (schedule_type IN ('manual', 'daily', 'weekly')),
  status TEXT NOT NULL DEFAULT 'completed'
    CHECK (status IN ('completed', 'verified', 'failed')),
  size_bytes INTEGER NOT NULL DEFAULT 0,
  checksum_sha256 TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  created_by TEXT NOT NULL,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  restored_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS aurabeat_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'expired', 'cancelled')),
  amount_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ
);

ALTER TABLE aurabeat_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE aurabeat_admin_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE aurabeat_admin_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE aurabeat_music_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE aurabeat_feedback_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE aurabeat_app_config_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE aurabeat_backups ENABLE ROW LEVEL SECURITY;
ALTER TABLE aurabeat_subscriptions ENABLE ROW LEVEL SECURITY;
