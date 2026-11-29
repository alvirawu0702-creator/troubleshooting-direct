CREATE INDEX audit_site_visibility ON audit(resource,action,id DESC)
WHERE action IN ('publish','enable-flow','disable-flow','offline','rollback','withdraw');
