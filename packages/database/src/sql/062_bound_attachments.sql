SET LOCAL search_path=senche,pg_catalog,pg_temp;
CREATE TABLE wf_bound_attachment (
  file_id text PRIMARY KEY,
  task_id text NOT NULL REFERENCES wf_task,
  form_version_id text NOT NULL REFERENCES wf_form_version,
  field_key text NOT NULL,
  actor_id text NOT NULL REFERENCES sys_user,
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 2097152)
);
