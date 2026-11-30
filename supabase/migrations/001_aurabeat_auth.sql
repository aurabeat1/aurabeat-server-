-- AuraBeat Production Authentication & Account Management Schema
-- Compatible with PostgreSQL / Supabase

CREATE TABLE IF NOT EXISTS aurabeat_users (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  password_hash TEXT,
  account_status TEXT NOT NULL DEFAULT 'pending_verification'
    CHECK (account_status IN ('active', 'pending_verification', 'suspended', 'deleted')),
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_aurabeat_users_email ON aurabeat_users (LOWER(email));

CREATE TABLE IF NOT EXISTS aurabeat_auth_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES aurabeat_users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'github', 'email')),
  provider_user_id TEXT NOT NULL,
  provider_email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_user_id)
);

CREATE INDEX IF NOT EXISTS idx_aurabeat_identities_user_id ON aurabeat_auth_identities (user_id);

CREATE TABLE IF NOT EXISTS aurabeat_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES aurabeat_users(id) ON DELETE CASCADE,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  device_name TEXT NOT NULL DEFAULT 'Web Browser',
  user_agent TEXT NOT NULL DEFAULT 'unknown',
  ip_address TEXT NOT NULL DEFAULT 'unknown',
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_aurabeat_sessions_user_id ON aurabeat_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_aurabeat_sessions_expires_at ON aurabeat_sessions (expires_at);

CREATE TABLE IF NOT EXISTS aurabeat_verification_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES aurabeat_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('email_verify', 'password_reset')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_aurabeat_verif_user_id ON aurabeat_verification_tokens (user_id);

CREATE TABLE IF NOT EXISTS aurabeat_security_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES aurabeat_users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  ip_address TEXT NOT NULL DEFAULT 'unknown',
  user_agent TEXT NOT NULL DEFAULT 'unknown',
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_aurabeat_events_user_id ON aurabeat_security_events (user_id);

-- Row-Level Security: block unauthenticated/anon direct client table access
ALTER TABLE aurabeat_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE aurabeat_auth_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE aurabeat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE aurabeat_verification_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE aurabeat_security_events ENABLE ROW LEVEL SECURITY;
