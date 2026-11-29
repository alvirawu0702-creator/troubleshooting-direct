CREATE TABLE IF NOT EXISTS auth_members (
  tenant_key text NOT NULL,
  open_id text NOT NULL,
  roles text[] NOT NULL DEFAULT ARRAY['member'],
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_key, open_id),
  CHECK (roles <@ ARRAY['admin','editor','reviewer','member'] AND cardinality(roles) > 0)
);
CREATE TABLE IF NOT EXISTS auth_challenges (
  state_hash text PRIMARY KEY,
  browser_hash text NOT NULL,
  verifier text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_challenges_expiry ON auth_challenges(expires_at);
CREATE TABLE IF NOT EXISTS auth_sessions (
  session_hash text PRIMARY KEY,
  tenant_key text NOT NULL,
  open_id text NOT NULL,
  token_cipher text NOT NULL,
  csrf text NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_key, open_id) REFERENCES auth_members(tenant_key, open_id)
);
CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at);
CREATE INDEX IF NOT EXISTS auth_sessions_member ON auth_sessions(tenant_key, open_id);
