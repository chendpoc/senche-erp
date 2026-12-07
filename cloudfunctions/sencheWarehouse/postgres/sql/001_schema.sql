CREATE TABLE sys_dept (
  id text PRIMARY KEY,
  name text NOT NULL,
  parent_id text REFERENCES sys_dept,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE sys_user (
  id text PRIMARY KEY,
  name text NOT NULL,
  dept_id text REFERENCES sys_dept,
  status text NOT NULL CHECK (status IN ('active', 'disabled')),
  token_version integer NOT NULL DEFAULT 1,
  phone_hmac text UNIQUE CHECK (phone_hmac ~ '^[0-9a-f]{64}$'),
  phone_masked text CHECK (phone_masked ~ '^[0-9]{3}[*]{4}[0-9]{4}$'),
  password_hash text,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE sys_user_identity (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES sys_user,
  provider text NOT NULL,
  openid text NOT NULL,
  UNIQUE (provider, openid),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE sys_role (
  id text PRIMARY KEY,
  name text NOT NULL,
  data_scope text NOT NULL CHECK (data_scope IN ('ALL','DEPT_AND_CHILD','DEPT','SELF','CUSTOM')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE sys_menu (
  id text PRIMARY KEY,
  parent_id text REFERENCES sys_menu,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('directory','menu','action')),
  client_scope text NOT NULL CHECK (client_scope IN ('web','miniprogram','both')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE sys_user_role (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES sys_user,
  role_id text NOT NULL REFERENCES sys_role,
  UNIQUE (user_id, role_id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE sys_role_menu (
  id text PRIMARY KEY,
  role_id text NOT NULL REFERENCES sys_role,
  menu_id text NOT NULL REFERENCES sys_menu,
  UNIQUE (role_id, menu_id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE sys_mp_allowlist (
  id text PRIMARY KEY,
  phone_hmac text NOT NULL UNIQUE CHECK (phone_hmac ~ '^[0-9a-f]{64}$'),
  phone_masked text NOT NULL CHECK (phone_masked ~ '^[0-9]{3}[*]{4}[0-9]{4}$'),
  dept_id text REFERENCES sys_dept,
  bound_user_id text REFERENCES sys_user,
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE sys_mp_allowlist_role (
  id text PRIMARY KEY,
  allowlist_id text NOT NULL REFERENCES sys_mp_allowlist,
  role_id text NOT NULL REFERENCES sys_role,
  UNIQUE (allowlist_id, role_id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE sys_user_access_token (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES sys_user,
  token_digest text NOT NULL UNIQUE,
  refresh_digest text UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  client_scope text NOT NULL CHECK (client_scope IN ('web','miniprogram')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE sys_audit_log (
  id text PRIMARY KEY,
  actor_id text REFERENCES sys_user,
  action text NOT NULL,
  object_id text,
  detail jsonb NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE biz_category (
  id text PRIMARY KEY,
  parent_id text REFERENCES biz_category DEFERRABLE INITIALLY DEFERRED,
  name text NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE biz_shelf (
  id text PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  area text,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE sys_role_data_scope (
  id text PRIMARY KEY,
  role_id text NOT NULL REFERENCES sys_role,
  dept_id text REFERENCES sys_dept,
  shelf_id text REFERENCES biz_shelf,
  CHECK (num_nonnulls(dept_id, shelf_id) = 1),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE biz_sample (
  id text PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  status text NOT NULL,
  owner_id text REFERENCES sys_user,
  category_id text REFERENCES biz_category,
  supplier text,
  brand text,
  delivery_mode text,
  extra_data jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(extra_data) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE biz_sample_unit (
  id text PRIMARY KEY,
  sample_id text NOT NULL REFERENCES biz_sample,
  shelf_id text REFERENCES biz_shelf,
  status text NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE biz_sample_attachment (
  id text PRIMARY KEY,
  sample_id text NOT NULL REFERENCES biz_sample,
  file_id text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE biz_sample_exception (
  id text PRIMARY KEY,
  sample_id text REFERENCES biz_sample,
  assignee_id text REFERENCES sys_user,
  status text NOT NULL,
  note text,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE wf_definition (
  id text PRIMARY KEY,
  name text NOT NULL,
  draft jsonb NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE wf_definition_version (
  id text PRIMARY KEY,
  definition_id text NOT NULL REFERENCES wf_definition,
  number integer NOT NULL CHECK (number > 0),
  snapshot jsonb NOT NULL,
  UNIQUE (definition_id, number),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE wf_form_schema (
  id text PRIMARY KEY,
  name text NOT NULL,
  draft jsonb NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE wf_form_version (
  id text PRIMARY KEY,
  schema_id text NOT NULL REFERENCES wf_form_schema,
  number integer NOT NULL CHECK (number > 0),
  snapshot jsonb NOT NULL,
  UNIQUE (schema_id, number),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE wf_instance (
  id text PRIMARY KEY,
  sample_id text NOT NULL REFERENCES biz_sample,
  definition_version_id text NOT NULL REFERENCES wf_definition_version,
  status text NOT NULL,
  state jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE wf_task (
  id text PRIMARY KEY,
  instance_id text NOT NULL REFERENCES wf_instance,
  node_id text NOT NULL,
  assignee_user_id text REFERENCES sys_user,
  status text NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE wf_form_submission (
  id text PRIMARY KEY,
  task_id text NOT NULL REFERENCES wf_task,
  form_version_id text NOT NULL REFERENCES wf_form_version,
  actor_id text NOT NULL REFERENCES sys_user,
  values_json jsonb NOT NULL,
  field_diffs jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE biz_excel_template (
  id text PRIMARY KEY,
  name text NOT NULL,
  fields jsonb NOT NULL,
  file_id text,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE biz_excel_import_job (
  id text PRIMARY KEY,
  template_id text NOT NULL REFERENCES biz_excel_template,
  actor_id text NOT NULL REFERENCES sys_user,
  file_id text NOT NULL,
  status text NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE biz_excel_import_row_log (
  id text PRIMARY KEY,
  job_id text NOT NULL REFERENCES biz_excel_import_job,
  row_number integer NOT NULL CHECK (row_number > 0),
  status text NOT NULL,
  detail jsonb NOT NULL,
  UNIQUE (job_id,row_number),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE INDEX biz_sample_status_owner_created ON biz_sample (status, owner_id, created_at DESC);

CREATE INDEX biz_sample_extra_data ON biz_sample USING gin (extra_data);

CREATE INDEX wf_task_assignee_status ON wf_task (assignee_user_id, status);

CREATE FUNCTION reject_snapshot_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Published snapshots are immutable';
END;
$$;

CREATE TRIGGER immutable_snapshot BEFORE UPDATE OR DELETE ON wf_definition_version FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();

CREATE TRIGGER immutable_snapshot BEFORE UPDATE OR DELETE ON wf_form_version FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();
