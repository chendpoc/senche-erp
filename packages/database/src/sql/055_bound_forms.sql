SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Independent sample forms are not part of the public workflow timeline.
CREATE TABLE wf_bound_submission (
  id text PRIMARY KEY,
  task_id text NOT NULL REFERENCES wf_task,
  form_version_id text NOT NULL REFERENCES wf_form_version,
  revision integer NOT NULL CHECK (revision > 0),
  action_type text NOT NULL CHECK (action_type IN ('submit','update')),
  actor_id text NOT NULL REFERENCES sys_user,
  values_json jsonb NOT NULL,
  field_diffs jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(task_id,form_version_id,revision)
);
CREATE TRIGGER immutable_bound_form BEFORE UPDATE OR DELETE ON wf_bound_submission
  FOR EACH ROW EXECUTE FUNCTION reject_snapshot_change();

CREATE FUNCTION check_bound_versions() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE binding jsonb;
BEGIN
  FOR binding IN SELECT b FROM jsonb_array_elements(NEW.snapshot->'nodes') n,
    jsonb_array_elements(n->'form_bindings') b LOOP
    IF binding->>'scope' IS DISTINCT FROM 'sample' OR binding->>'role_id'='external_buyer'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF NOT EXISTS(SELECT FROM wf_form_version v JOIN wf_form_schema s ON s.id=v.schema_id
      JOIN sys_role r ON r.id=binding->>'role_id'
      WHERE v.id=binding->>'form_version_id' AND s.state='active' AND s.deleted_at IS NULL
      AND v.deleted_at IS NULL AND r.deleted_at IS NULL FOR SHARE OF s,r,v)
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER check_bound_versions BEFORE INSERT ON wf_definition_version
  FOR EACH ROW EXECUTE FUNCTION check_bound_versions();
