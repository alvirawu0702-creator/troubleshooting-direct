-- A public-document generation pins an immutable import and the GLM configuration.
-- Historical and separately queued Bailian tasks retain the approved excerpt policy.
ALTER TABLE knowledge_generations ALTER COLUMN policy_version DROP NOT NULL;
ALTER TABLE knowledge_generations ADD COLUMN full_document_config text;
ALTER TABLE knowledge_generations ADD CONSTRAINT generation_input_scope
  CHECK ((policy_version IS NULL) = (full_document_config IS NOT NULL));
