ALTER TABLE flow ADD COLUMN series_codes jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(series_codes)='array');
