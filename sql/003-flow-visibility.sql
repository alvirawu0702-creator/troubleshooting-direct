ALTER TABLE flow ADD COLUMN disabled boolean NOT NULL DEFAULT false,
                 ADD COLUMN visibility_revision integer NOT NULL DEFAULT 0;
