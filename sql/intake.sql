CREATE TABLE IF NOT EXISTS knowledge_imports (
  id text PRIMARY KEY, created_by text NOT NULL, request_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('text','html','docx')), title text NOT NULL,
  source_key text NOT NULL, source_hash text NOT NULL, filename text NOT NULL,
  parser_version text NOT NULL DEFAULT '1.1', state text NOT NULL DEFAULT 'queued',
  blocks jsonb, warnings jsonb NOT NULL DEFAULT '[]', created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(created_by,request_key)
);
CREATE TABLE IF NOT EXISTS media_versions (
  id text PRIMARY KEY, object_key text NOT NULL, sha256 text NOT NULL, mime text NOT NULL,
  byte_length integer NOT NULL, width integer, height integer, filename text NOT NULL, alt text NOT NULL,
  audience text NOT NULL CHECK(audience IN ('internal','owner')), rights text NOT NULL,
  source text NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS knowledge_policies (
  import_id text PRIMARY KEY REFERENCES knowledge_imports(id), enabled boolean NOT NULL, region text,
  settings_version text, account_review text, approved_blocks jsonb NOT NULL, version integer NOT NULL,
  approved_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS knowledge_generations (
  id text PRIMARY KEY, import_id text NOT NULL REFERENCES knowledge_imports(id),
  policy_version integer NOT NULL, created_by text NOT NULL, request_key text NOT NULL,
  state text NOT NULL DEFAULT 'queued', suggestion jsonb, model text, template_version text NOT NULL DEFAULT '1.1',
  usage jsonb, elapsed_ms integer, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(import_id,created_by,request_key)
);
