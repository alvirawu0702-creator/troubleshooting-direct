ALTER TABLE draft ADD COLUMN edit_base_release_id text,
                  ADD COLUMN edit_base_epoch integer,
                  ADD CONSTRAINT draft_edit_origin CHECK ((edit_base_release_id IS NULL) = (edit_base_epoch IS NULL));
CREATE UNIQUE INDEX draft_edit_per_release ON draft(flow_id,edit_base_release_id,edit_base_epoch)
  WHERE edit_base_release_id IS NOT NULL;
