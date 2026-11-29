ALTER TABLE knowledge_imports ADD COLUMN reparsed_from text REFERENCES knowledge_imports(id);
CREATE UNIQUE INDEX knowledge_import_parse_snapshot ON knowledge_imports(reparsed_from,parser_version)
  WHERE reparsed_from IS NOT NULL;
