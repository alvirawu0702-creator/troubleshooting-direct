CREATE TABLE admin_workflow_revision (
  revision integer PRIMARY KEY CHECK (revision > 0),
  graph jsonb NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO admin_workflow_revision (revision, graph) VALUES (1, '{
  "nodes": [
    {"id":"start","type":"start","label":"读取知识全文","x":32,"y":32,"config":{}},
    {"id":"generate","type":"generate","label":"生成排障步骤","x":330,"y":32,"config":{}},
    {"id":"validate","type":"validate","label":"校验排障路径","x":330,"y":194,"config":{}},
    {"id":"output","type":"output","label":"输出流程草稿","x":32,"y":194,"config":{}}
  ],
  "edges": [
    {"from":"start","to":"generate","port":"next"},
    {"from":"generate","to":"validate","port":"next"},
    {"from":"validate","to":"output","port":"next"}
  ]
}');
