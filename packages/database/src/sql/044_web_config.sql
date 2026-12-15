-- Configuration travels through the same authenticated, idempotent gateway in both deployments.
CREATE FUNCTION stage_web_config_v1(uid text, op text, body jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  is_form boolean:=split_part(op,'.',2)='form';
  command text:=split_part(op,'.',3);
  root_table text:=CASE WHEN is_form THEN 'wf_form_schema' ELSE 'wf_definition' END;
  version_table text:=CASE WHEN is_form THEN 'wf_form_version' ELSE 'wf_definition_version' END;
  parent_column text:=CASE WHEN is_form THEN 'schema_id' ELSE 'definition_id' END;
  marker text:=CASE WHEN is_form THEN 'fields' ELSE 'nodes' END;
  target text:=body->>'id';
  expected integer:=(body->>'expectedVersion')::int;
  snapshot_id text;
  current_row record;
  answer jsonb;
  n jsonb;
  policy jsonb;
BEGIN
  IF current_setting('senche.client_scope',true) IS DISTINCT FROM 'web' OR NOT EXISTS(
    SELECT FROM stage_sample_grants(uid,CASE WHEN command IN ('publish','archive') THEN 'workflow:def:publish' ELSE 'workflow:def:manage' END)
  ) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF command='list' THEN
    EXECUTE format('SELECT coalesce(jsonb_agg(row_to_json(r)),''[]'') FROM (
      SELECT id,name,state,version,active_version_id,updated_at FROM %I WHERE deleted_at IS NULL AND draft ? $1
      ORDER BY updated_at DESC,id) r',root_table) INTO answer USING marker;
    RETURN answer;
  ELSIF command='options' THEN
    RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'name',s.name,'number',v.number,'snapshot',v.snapshot)),'[]')
      FROM wf_form_version v JOIN wf_form_schema s ON s.id=v.schema_id
      WHERE s.deleted_at IS NULL AND s.state='active' AND v.deleted_at IS NULL AND v.snapshot ? 'fields'
        AND CASE WHEN body ? 'ids' THEN body->'ids' ? v.id ELSE v.id=s.active_version_id END);
  ELSIF command='detail' THEN
    EXECUTE format('SELECT jsonb_build_object(''draft'',d.draft,''version'',d.version,''name'',d.name,''versions'',(
      SELECT coalesce(jsonb_agg(jsonb_build_object(''id'',v.id,''number'',v.number,''date'',v.created_at) ORDER BY v.number DESC),''[]'')
      FROM %I v WHERE v.%I=d.id AND v.deleted_at IS NULL)) FROM %I d WHERE d.id=$1 AND d.deleted_at IS NULL AND draft ? $2',
      version_table,parent_column,root_table) INTO answer USING target,marker;
    IF answer IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    RETURN answer;
  ELSIF command='get' THEN
    EXECUTE format('SELECT snapshot FROM %I WHERE id=$1 AND deleted_at IS NULL AND snapshot ? $2',version_table)
      INTO answer USING target,marker;
    IF answer IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    RETURN answer;
  END IF;
  IF command='save' AND expected=0 THEN
    EXECUTE format('INSERT INTO %I(id,name,draft) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING version',root_table)
      INTO answer USING target,body->>'name',body->'draft';
    IF answer IS NULL THEN RAISE EXCEPTION 'ALREADY_EXISTS'; END IF;
  ELSE
    EXECUTE format('SELECT version,state,draft FROM %I WHERE id=$1 AND deleted_at IS NULL AND draft ? $2 FOR UPDATE',root_table)
      INTO current_row USING target,marker;
    IF current_row.version IS NULL OR current_row.version IS DISTINCT FROM expected OR current_row.state='archived'
      THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
    IF command='save' THEN
      EXECUTE format('UPDATE %I SET name=$2,draft=$3,version=version+1,updated_at=now() WHERE id=$1',root_table)
        USING target,body->>'name',body->'draft';
    ELSIF command='archive' THEN
      EXECUTE format('UPDATE %I SET state=''archived'',version=version+1,updated_at=now() WHERE id=$1',root_table) USING target;
    ELSIF command='publish' THEN
      -- Only the exact draft validated by the server may be frozen.
      IF current_row.draft IS DISTINCT FROM body->'draft' THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
      IF is_form THEN
        INSERT INTO wf_field_registry(field_key,storage_target,excel_column_key,type)
          SELECT f->>'field_key',f->>'storage_target',f->>'excel_column_key',f->>'type'
          FROM jsonb_array_elements(current_row.draft->'fields') f ORDER BY 1 ON CONFLICT DO NOTHING;
        IF EXISTS(SELECT FROM jsonb_array_elements(current_row.draft->'fields') f WHERE NOT EXISTS(
          SELECT FROM wf_field_registry WHERE field_key=f->>'field_key' AND storage_target=f->>'storage_target'
          AND excel_column_key=f->>'excel_column_key' AND type=f->>'type')) THEN RAISE EXCEPTION 'ALREADY_EXISTS'; END IF;
      ELSE
        FOR n IN SELECT value FROM jsonb_array_elements(current_row.draft->'nodes') LOOP
          policy:=n->'assignee_policy';
          IF n->>'form_version_id' IS NOT NULL AND NOT EXISTS(
            SELECT FROM wf_form_version v JOIN wf_form_schema s ON s.id=v.schema_id WHERE v.id=n->>'form_version_id'
            AND s.deleted_at IS NULL AND s.state='active' AND v.deleted_at IS NULL FOR SHARE OF s)
            THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
          IF (policy->>'kind'='user' AND NOT EXISTS(SELECT FROM sys_user WHERE id=policy->>'id' AND status='active' AND deleted_at IS NULL FOR SHARE))
            OR (policy->>'kind'='department_head' AND policy ? 'id' AND NOT EXISTS(SELECT FROM sys_dept WHERE id=policy->>'id' AND deleted_at IS NULL FOR SHARE))
            OR EXISTS(SELECT FROM (SELECT jsonb_object_keys(n->'role_permissions') AS role_id
              UNION SELECT policy->>'id' WHERE policy->>'kind'='role'
              UNION SELECT value FROM jsonb_each_text(policy->'routes')) roles
              WHERE NOT EXISTS(SELECT FROM sys_role WHERE id=roles.role_id AND deleted_at IS NULL FOR SHARE))
            THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        END LOOP;
      END IF;
      snapshot_id:=gen_random_uuid()::text;
      EXECUTE format('INSERT INTO %I(id,%I,number,snapshot) SELECT $1,$2,coalesce(max(number),0)+1,$3 FROM %I WHERE %I=$2',
        version_table,parent_column,version_table,parent_column) USING snapshot_id,target,current_row.draft;
      EXECUTE format('UPDATE %I SET state=''active'',active_version_id=$2,version=version+1,updated_at=now() WHERE id=$1',root_table)
        USING target,snapshot_id;
    ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
    END IF;
  END IF;
  RETURN jsonb_build_object('id',target,'version',expected+1,'audit',jsonb_build_object('before',expected,'after',expected+1,'snapshotId',snapshot_id));
END $$;
REVOKE ALL ON FUNCTION stage_web_config_v1(text,text,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION stage_excel_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF operation LIKE 'excel.workflow.%' OR operation LIKE 'excel.form.%' THEN
    RETURN stage_web_config_v1(uid,operation,input);
  END IF;
  CASE operation
    WHEN 'excel.ledger' THEN
      result:=stage_excel_ledger_v1(uid,input);
      INSERT INTO sys_audit_log(id,actor_id,action,detail) VALUES(gen_random_uuid()::text,uid,operation,jsonb_build_object('total',jsonb_array_length(result->'rows')));
      RETURN result;
    WHEN 'excel.history.list' THEN
      IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:export:xlsx') UNION ALL SELECT FROM stage_sample_grants(uid,'sample:import:xlsx') UNION ALL SELECT FROM stage_sample_grants(uid,'excel:template:download') UNION ALL SELECT FROM stage_sample_grants(uid,'workflow:def:manage'))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      RETURN (SELECT coalesce(jsonb_agg(row_to_json(r)),'[]') FROM (
        SELECT a.id,u.name AS actor,a.action,a.created_at,a.object_id,j.template_id,a.detail->>'total' AS total,a.detail->>'failed' AS failed
        FROM sys_audit_log a JOIN sys_user u ON u.id=a.actor_id LEFT JOIN biz_excel_import_job j ON j.id=a.object_id AND j.actor_id=uid AND j.deleted_at IS NULL WHERE a.actor_id=uid AND a.deleted_at IS NULL
          AND a.action IN ('excel.previewImport','excel.commitImport','excel.ledger','excel.exportTemplate') ORDER BY a.created_at DESC,a.id LIMIT 100) r);
    WHEN 'excel.templateContext' THEN RETURN stage_excel_template_context_v1(uid,input);
    WHEN 'excel.previewImport' THEN
      result:=stage_excel_preview_v1(uid,input);
      RETURN result||jsonb_build_object('audit',jsonb_build_object('total',result->'total','failed',result->'failed'));
    WHEN 'excel.commitImport' THEN RETURN stage_excel_commit_v1(uid,input);
    ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
  END CASE;
END $$;
