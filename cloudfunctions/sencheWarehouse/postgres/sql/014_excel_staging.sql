CREATE TABLE biz_excel_staged_file (
  file_id text PRIMARY KEY,
  actor_id text NOT NULL REFERENCES sys_user,
  node_key text NOT NULL,
  field_key text NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 2097152),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours'
);
CREATE INDEX excel_files_by_actor ON biz_excel_staged_file(actor_id,node_key,expires_at);
