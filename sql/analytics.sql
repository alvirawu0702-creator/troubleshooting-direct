CREATE TABLE IF NOT EXISTS flow_event (
  event_id uuid PRIMARY KEY,
  event_time timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  name text NOT NULL CHECK (name IN ('flow_open','flow_start','step_view','action_click','resolved')),
  flow_id text NOT NULL,
  release_id text NOT NULL,
  step_id text,
  action_id text,
  visitor_id uuid,
  session_id uuid NOT NULL
);
CREATE INDEX IF NOT EXISTS event_time_flow ON flow_event(event_time,flow_id);
CREATE INDEX IF NOT EXISTS event_flow_release_time ON flow_event(flow_id,release_id,event_time);
CREATE TABLE IF NOT EXISTS event_budget (
  source_digest text NOT NULL,
  minute timestamptz NOT NULL,
  events integer NOT NULL,
  PRIMARY KEY (source_digest,minute)
);
CREATE INDEX IF NOT EXISTS event_budget_minute ON event_budget(minute);
