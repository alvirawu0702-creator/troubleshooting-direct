ALTER TABLE review ADD COLUMN publication_mode text NOT NULL DEFAULT 'review'
  CHECK (publication_mode IN ('review','direct'));
ALTER TABLE review ADD CONSTRAINT direct_snapshot_without_review
  CHECK (publication_mode <> 'direct' OR (state='published' AND reviewers='[]'::jsonb AND decided_by IS NULL AND decided_at IS NULL));
