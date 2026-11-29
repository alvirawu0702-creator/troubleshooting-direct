CREATE TABLE flow (
  id text PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  active_release_id text,
  epoch integer NOT NULL DEFAULT 0,
  service_links jsonb NOT NULL
);
CREATE TABLE draft (
  id text PRIMARY KEY,
  flow_id text NOT NULL REFERENCES flow,
  source_id text NOT NULL,
  owner_id text NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'editing' CHECK (state IN ('editing','review','approved','published')),
  graph jsonb NOT NULL
);
CREATE INDEX draft_flow ON draft(flow_id);
CREATE TABLE review (
  id text PRIMARY KEY,
  draft_id text NOT NULL REFERENCES draft,
  flow_id text NOT NULL REFERENCES flow,
  revision integer NOT NULL,
  source_id text NOT NULL,
  graph jsonb NOT NULL,
  reviewers jsonb NOT NULL,
  submitter text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','returned','cancelled','published')),
  expected_epoch integer NOT NULL,
  decided_by text,
  decided_at timestamptz,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(draft_id,revision)
);
CREATE TABLE flow_release (
  id text PRIMARY KEY,
  flow_id text NOT NULL REFERENCES flow,
  review_id text NOT NULL UNIQUE REFERENCES review,
  previous_id text REFERENCES flow_release,
  summary jsonb NOT NULL,
  graph jsonb NOT NULL,
  summary_hash text NOT NULL,
  graph_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  withdrawn_by text,
  reason text
);
ALTER TABLE flow ADD FOREIGN KEY (active_release_id) REFERENCES flow_release;
CREATE INDEX release_flow_time ON flow_release(flow_id,created_at);
CREATE TABLE audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor text NOT NULL, action text NOT NULL, resource text NOT NULL, info jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE job (
  id text PRIMARY KEY, kind text NOT NULL, dedup text NOT NULL, payload jsonb NOT NULL,
  state text NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz, token text,
  last_error text, result jsonb, UNIQUE(kind,dedup)
);
CREATE INDEX job_ready ON job(state,available_at);
