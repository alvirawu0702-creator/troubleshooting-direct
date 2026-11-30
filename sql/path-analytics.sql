-- Nullable v2 fields keep historical visitor metrics intact. Only measured attempts feed path reports.
ALTER TABLE flow_event DROP CONSTRAINT flow_event_name_check;
ALTER TABLE flow_event ADD CONSTRAINT flow_event_name_check CHECK (name IN
  ('flow_open','flow_start','step_view','action_click','resolved','nav_click'));
ALTER TABLE flow_event
  ADD COLUMN attempt_id uuid,
  ADD COLUMN seq integer,
  ADD COLUMN answers jsonb,
  ADD COLUMN view_kind text,
  ADD COLUMN via_event_id uuid,
  ADD COLUMN outcome text CHECK (outcome IN ('completed','unsuccessful')),
  ADD CONSTRAINT flow_event_attempt_pair CHECK ((attempt_id IS NULL) = (seq IS NULL) AND seq>0);
CREATE UNIQUE INDEX path_attempt_sequence ON flow_event(flow_id,release_id,attempt_id,seq) WHERE attempt_id IS NOT NULL;
CREATE INDEX path_terminal_sequence ON flow_event(flow_id,release_id,attempt_id,seq) WHERE outcome IS NOT NULL;
