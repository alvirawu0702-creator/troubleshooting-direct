CREATE TABLE engineer_reader_stores (
  tenant_key text NOT NULL,
  store_id text NOT NULL,
  enabled boolean NOT NULL,
  PRIMARY KEY (tenant_key,store_id)
);
ALTER TABLE engineer_reader_grants ADD COLUMN store_id text;
-- Grants created by the pre-store pilot need an explicit store assignment.
INSERT INTO engineer_reader_stores(tenant_key,store_id,enabled)
  SELECT DISTINCT tenant_key,'unassigned',false FROM engineer_reader_grants;
UPDATE engineer_reader_grants SET store_id='unassigned' WHERE store_id IS NULL;
ALTER TABLE engineer_reader_grants ALTER COLUMN store_id SET NOT NULL;
ALTER TABLE engineer_reader_grants ADD FOREIGN KEY (tenant_key,store_id)
  REFERENCES engineer_reader_stores(tenant_key,store_id);
