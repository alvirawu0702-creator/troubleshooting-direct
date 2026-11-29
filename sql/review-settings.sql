CREATE TABLE admin_approval_settings (
  tenant_key text PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('any','all')),
  reviewers jsonb NOT NULL,
  version integer NOT NULL
);

CREATE TABLE admin_approval_candidates (
  tenant_key text NOT NULL,
  admin_id text NOT NULL,
  open_id text NOT NULL,
  name text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_key, admin_id, open_id)
);
CREATE INDEX admin_approval_candidates_expiry ON admin_approval_candidates(expires_at);

ALTER TABLE auth_challenges ADD COLUMN directory_admin text;
