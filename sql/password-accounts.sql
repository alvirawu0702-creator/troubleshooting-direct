CREATE TABLE IF NOT EXISTS admin_workspace_identity (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  tenant_key text NOT NULL,
  app_id text NOT NULL,
  provisioned boolean NOT NULL DEFAULT false
);

CREATE TABLE admin_password_accounts (
  id text PRIMARY KEY DEFAULT ('pwd_' || gen_random_uuid()::text),
  username text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('admin','editor')),
  active boolean NOT NULL DEFAULT true,
  verifier text NOT NULL,
  bootstrap boolean NOT NULL DEFAULT false
);
CREATE TABLE admin_password_sessions (
  token_hash text PRIMARY KEY,
  tenant_key text NOT NULL,
  account_id text NOT NULL REFERENCES admin_password_accounts(id),
  csrf text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX admin_password_sessions_account ON admin_password_sessions(account_id);
CREATE INDEX admin_password_sessions_expiry ON admin_password_sessions(expires_at);
