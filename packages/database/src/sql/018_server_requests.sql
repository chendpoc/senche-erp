CREATE TABLE sys_idempotency_key (
  workspace_id text NOT NULL,
  actor_id text NOT NULL REFERENCES sys_user(id),
  operation text NOT NULL,
  request_key text NOT NULL,
  payload_digest text NOT NULL CHECK (length(payload_digest) = 64),
  response jsonb,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(workspace_id, actor_id, operation, request_key)
);
CREATE INDEX sys_idempotency_expiry ON sys_idempotency_key(expires_at);

CREATE TABLE sys_bridge_jti (
  jti uuid PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sys_bridge_jti_expiry ON sys_bridge_jti(expires_at);

INSERT INTO sys_role(id,name,data_scope) VALUES ('hr_viewer','人事只读统计','ALL');
INSERT INTO sys_role_menu(id,role_id,menu_id)
VALUES ('hr_viewer/stats:hr:view','hr_viewer','stats:hr:view');
