ALTER TABLE auth_challenges ADD COLUMN audience text NOT NULL DEFAULT 'workbench'
  CHECK (audience IN ('workbench','engineer')), ADD COLUMN return_path text;
ALTER TABLE auth_sessions ADD COLUMN audience text NOT NULL DEFAULT 'workbench'
  CHECK (audience IN ('workbench','engineer'));

CREATE TABLE engineer_reader_grants (
  tenant_key text NOT NULL,
  open_id text NOT NULL,
  PRIMARY KEY (tenant_key, open_id),
  FOREIGN KEY (tenant_key, open_id) REFERENCES auth_members
);
