-- A flow may cite several knowledge articles. Its first source owns the display name.
CREATE TABLE kb_flow_name_owner (
  flow_id text PRIMARY KEY,
  knowledge_id text NOT NULL,
  FOREIGN KEY (knowledge_id,flow_id) REFERENCES kb_flow_link(knowledge_id,flow_id) ON DELETE CASCADE
);
CREATE INDEX kb_flow_name_by_article ON kb_flow_name_owner(knowledge_id,flow_id);
CREATE VIEW flow_knowledge_name AS
  SELECT owner.flow_id,article.id AS knowledge_id,article.title
  FROM kb_flow_name_owner owner JOIN kb_article article ON article.id=owner.knowledge_id
  WHERE article.deleted_at IS NULL;

DROP INDEX audit_site_visibility;
CREATE INDEX audit_site_visibility ON audit(resource,action,id DESC)
  WHERE action IN ('publish','enable-flow','disable-flow','offline','rollback','withdraw','rename-flow');

-- Some older drafts have no recorded generation time. Their dated source revision
-- is the earliest traceable evidence in that case. Knowledge IDs break timestamp ties.
CREATE VIEW kb_historical_flow_sources AS
  WITH generation AS (
    SELECT info->>'draftId' AS draft_id,min(created_at) AS created_at FROM audit
    WHERE action='generate-knowledge-flow' GROUP BY info->>'draftId'
  ), uses AS (
    SELECT d.flow_id,r.knowledge_id,COALESCE(g.created_at,r.created_at) AS used_at
    FROM draft d JOIN kb_revision r ON r.source_id=d.source_id
    LEFT JOIN generation g ON g.draft_id=d.id
    UNION ALL
    SELECT v.flow_id,r.knowledge_id,v.created_at
    FROM review v JOIN kb_revision r ON r.source_id=v.source_id
  )
  SELECT u.flow_id,u.knowledge_id,min(u.used_at) AS first_used_at
  FROM uses u JOIN kb_article a ON a.id=u.knowledge_id AND a.deleted_at IS NULL
  GROUP BY u.flow_id,u.knowledge_id;

-- Title metadata can change without rewriting an approved snapshot. Advance the
-- publisher cursor and invalidate each affected release in the same transaction.
CREATE FUNCTION kb_notify_flow_name(named_flow text,source_knowledge text,actor_id text,first_binding boolean)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  affected text[];
  slug_value text;
  change_id bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('field-guide/catalog-audit'));
  SELECT f.slug,array_agg(r.id ORDER BY r.id) INTO slug_value,affected
    FROM flow f JOIN flow_release r ON r.flow_id=f.id
    JOIN flow_knowledge_name n ON n.flow_id=f.id
    WHERE f.id=named_flow AND r.withdrawn_at IS NULL
      AND (NOT first_binding OR r.summary->>'title' IS DISTINCT FROM n.title)
    GROUP BY f.slug;
  IF affected IS NULL THEN RETURN; END IF;
  INSERT INTO audit(actor,action,resource,info)
    VALUES(actor_id,'rename-flow',named_flow,jsonb_build_object('knowledgeId',source_knowledge))
    RETURNING id INTO change_id;
  INSERT INTO job(id,kind,dedup,payload)
    SELECT gen_random_uuid()::text,'purge','rename/'||change_id||'/'||rid,
      jsonb_build_object('releaseId',rid,'slug',slug_value)
    FROM unnest(affected) AS rid;
END;
$$;

CREATE FUNCTION kb_flow_name_bound() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM kb_notify_flow_name(NEW.flow_id,NEW.knowledge_id,'system/knowledge-link',true);
  RETURN NULL;
END;
$$;
CREATE TRIGGER kb_flow_name_bound AFTER INSERT ON kb_flow_name_owner
  FOR EACH ROW EXECUTE FUNCTION kb_flow_name_bound();

CREATE FUNCTION kb_propagate_article_title() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  named_flow text;
  author text;
BEGIN
  SELECT r.created_by INTO author FROM kb_revision r WHERE r.knowledge_id=NEW.id AND r.revision=NEW.revision;
  FOR named_flow IN SELECT flow_id FROM kb_flow_name_owner WHERE knowledge_id=NEW.id ORDER BY flow_id LOOP
    PERFORM kb_notify_flow_name(named_flow,NEW.id,COALESCE(author,'system/knowledge'),false);
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER kb_article_flow_name AFTER UPDATE OF title ON kb_article
  FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title) EXECUTE FUNCTION kb_propagate_article_title();

-- Restore all provable historical links before choosing among them.
INSERT INTO kb_flow_link(knowledge_id,flow_id)
  SELECT knowledge_id,flow_id FROM kb_historical_flow_sources ON CONFLICT DO NOTHING;
INSERT INTO kb_flow_name_owner(flow_id,knowledge_id)
  SELECT DISTINCT ON (l.flow_id) l.flow_id,l.knowledge_id
  FROM kb_flow_link l JOIN kb_article a ON a.id=l.knowledge_id AND a.deleted_at IS NULL
  LEFT JOIN kb_historical_flow_sources h USING (flow_id,knowledge_id)
  ORDER BY l.flow_id,h.first_used_at NULLS LAST,a.created_at,l.knowledge_id;

CREATE FUNCTION kb_choose_flow_name_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO kb_flow_name_owner(flow_id,knowledge_id)
    VALUES (NEW.flow_id,NEW.knowledge_id) ON CONFLICT (flow_id) DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER kb_flow_first_source AFTER INSERT ON kb_flow_link
  FOR EACH ROW EXECUTE FUNCTION kb_choose_flow_name_owner();
