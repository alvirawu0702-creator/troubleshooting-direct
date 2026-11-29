ALTER TABLE review
  ADD COLUMN policy text NOT NULL DEFAULT 'any' CHECK (policy IN ('any','all')),
  ADD COLUMN reviewer_names jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN votes jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN publish_on_approval boolean NOT NULL DEFAULT false,
  ADD COLUMN tenant_key text;

UPDATE review r SET tenant_key = (
  SELECT j.payload->>'tenant' FROM job j
  WHERE j.kind='notify' AND j.payload->>'reviewId'=r.id AND j.payload->>'tenant' IS NOT NULL
  LIMIT 1
);
UPDATE review SET votes=jsonb_build_object(decided_by,CASE WHEN state='published' THEN 'approved' ELSE state END)
WHERE decided_by IS NOT NULL AND state IN ('published','approved','returned');

-- Older releases were listed on the site only when they had an assigned series.
ALTER TABLE flow_release ADD COLUMN direct_link boolean NOT NULL DEFAULT false;
