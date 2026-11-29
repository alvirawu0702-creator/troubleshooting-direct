-- The label is a historical snapshot on revisions; catalog lookups use a stable category code.
ALTER TABLE kb_article DROP CONSTRAINT kb_article_category_fkey;
ALTER TABLE kb_revision DROP CONSTRAINT kb_revision_category_fkey;
ALTER TABLE kb_category ADD COLUMN code text;
UPDATE kb_category SET code=CASE sort_order
  WHEN 1 THEN 'error-code' WHEN 2 THEN 'power' WHEN 3 THEN 'battery-charging'
  WHEN 4 THEN 'vehicle-noise' WHEN 5 THEN 'motor-tire' WHEN 6 THEN 'mileage'
  WHEN 7 THEN 'app-device' WHEN 8 THEN 'throttle-brake' WHEN 9 THEN 'riding'
  WHEN 10 THEN 'appearance' WHEN 11 THEN 'lighting' END;
ALTER TABLE kb_category ALTER COLUMN code SET NOT NULL;
ALTER TABLE kb_category DROP CONSTRAINT kb_category_pkey;
ALTER TABLE kb_category ADD PRIMARY KEY(code), ADD UNIQUE(name);
ALTER TABLE kb_article ADD COLUMN category_code text REFERENCES kb_category(code);
ALTER TABLE kb_revision ADD COLUMN category_code text REFERENCES kb_category(code);
UPDATE kb_article a SET category_code=c.code FROM kb_category c WHERE a.category=c.name;
UPDATE kb_revision r SET category_code=c.code FROM kb_category c WHERE r.category=c.name;
DROP INDEX kb_catalog_filter;
CREATE INDEX kb_catalog_filter ON kb_article(category_code,status,updated_at DESC);
