-- Retain the immutable intake lineage so restart/backfill and retries cannot restore deleted articles.
ALTER TABLE kb_article ADD COLUMN deleted_at timestamptz, ADD COLUMN deletion_token text;
