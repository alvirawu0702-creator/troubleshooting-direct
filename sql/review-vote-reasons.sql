ALTER TABLE review ADD COLUMN vote_reasons jsonb NOT NULL DEFAULT '{}';

UPDATE review SET vote_reasons=jsonb_build_object(decided_by,reason)
WHERE decided_by IS NOT NULL AND reason IS NOT NULL AND state IN ('approved','published','returned');
