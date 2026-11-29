-- A workbench database belongs to one organization. Its catalog survives login-provider changes.
CREATE TABLE kb_category (
  name text PRIMARY KEY,
  sort_order integer UNIQUE NOT NULL
);
INSERT INTO kb_category(name,sort_order) VALUES
 ('Error Code',1),('Power On & Off',2),('Battery Charging',3),('Vehicle Noise',4),
 ('Motor and Tire',5),('Mileage Related',6),('App & Device Connection',7),
 ('Throttle and Brake',8),('Riding Experience',9),('Appearance Damaged',10),('Lighting Related',11);

CREATE TABLE kb_article (
  id text PRIMARY KEY,
  revision integer NOT NULL CHECK (revision>0),
  status text NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled','disabled')),
  title text NOT NULL, category text REFERENCES kb_category(name),
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kb_catalog_order ON kb_article(updated_at DESC,id);
CREATE INDEX kb_catalog_filter ON kb_article(category,status,updated_at DESC);
CREATE TABLE kb_revision (
  knowledge_id text NOT NULL REFERENCES kb_article(id),
  revision integer NOT NULL CHECK (revision>0),
  source_id text NOT NULL UNIQUE REFERENCES knowledge_imports(id),
  original_import_id text NOT NULL REFERENCES knowledge_imports(id),
  title text NOT NULL, category text REFERENCES kb_category(name),
  body_html text NOT NULL, content_hash text NOT NULL, language text NOT NULL,
  source_kind text NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(knowledge_id,revision)
);
CREATE INDEX kb_original ON kb_revision(original_import_id);
ALTER TABLE kb_article ADD CONSTRAINT kb_current_revision FOREIGN KEY(id,revision)
  REFERENCES kb_revision(knowledge_id,revision) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE kb_flow_link (
  knowledge_id text NOT NULL REFERENCES kb_article(id), flow_id text NOT NULL REFERENCES flow(id),
  PRIMARY KEY(knowledge_id,flow_id)
);
CREATE INDEX kb_reverse_flow ON kb_flow_link(flow_id,knowledge_id);
CREATE TABLE kb_staged_import(import_id text PRIMARY KEY REFERENCES knowledge_imports(id));
CREATE TABLE kb_creation_request (
  actor text NOT NULL, request_key text NOT NULL, payload_hash text NOT NULL,
  knowledge_id text NOT NULL REFERENCES kb_article(id), PRIMARY KEY(actor,request_key)
);
