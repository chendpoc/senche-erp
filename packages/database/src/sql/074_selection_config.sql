SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- The selection definition also drives new receipts. Both the direct and RPC writers
-- update these tables, so enforce the published contract at their common boundary.
CREATE FUNCTION selection_keep_active() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state<>'active' OR NEW.deleted_at IS NOT NULL OR NEW.active_version_id IS NULL
    OR NOT EXISTS(SELECT FROM senche.wf_definition_version
      WHERE id=NEW.active_version_id AND definition_id=OLD.id AND deleted_at IS NULL)
  THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER selection_keep_active BEFORE UPDATE OF state,deleted_at,active_version_id ON wf_definition
  FOR EACH ROW WHEN (OLD.id='standard-sample-v21') EXECUTE FUNCTION selection_keep_active();

CREATE FUNCTION selection_check_publish() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  seed jsonb;
  nodes jsonb;
  edges jsonb:=NEW.snapshot->'transitions';
  n jsonb;
  k text;
  base jsonb;
  role_key text;
  f record;
  original jsonb;
  source_key text;
  child_key text;
  join_key text;
  child_keys text[];
  used text[]:=ARRAY[]::text[];
BEGIN
  SELECT snapshot INTO STRICT seed FROM wf_definition_version WHERE id='standard-sample-v21/1';
  SELECT jsonb_object_agg(x->>'node_key',x) INTO nodes FROM jsonb_array_elements(NEW.snapshot->'nodes') x;
  IF nodes IS NULL OR jsonb_array_length(NEW.snapshot->'nodes') IS DISTINCT FROM
    (SELECT count(*) FROM jsonb_object_keys(nodes)) OR edges IS NULL
  THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;

  FOR base IN SELECT value FROM jsonb_array_elements(seed->'nodes') LOOP
    k:=base->>'node_key';
    n:=nodes->k;
    -- Built-in decisions, assignees and field grants cannot be replaced by a client.
    IF n IS NULL OR n - ARRAY['layout','category_forms','form_version_id'] IS DISTINCT FROM
        base - ARRAY['layout','category_forms','form_version_id']
      OR (k IN ('N1_SUBMIT','N2_WAREHOUSE_IN','N4_CONFIRM_MEETING','END_KEEP')
        AND (n->'form_version_id' IS DISTINCT FROM base->'form_version_id' OR n ? 'category_forms'))
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    used:=array_append(used,k);
  END LOOP;

  -- Walk each original route. Only simple forward sections accept inserted tasks
  -- or a fan-out of tasks with a single join. Consume all edges to reject shortcuts.
  FOR original IN SELECT value FROM jsonb_array_elements(seed->'transitions') LOOP
    source_key:=original->>'from';
    IF source_key IN ('N3_SAMPLE_AUDIT','N4_PRE_PRICING','N4_CONFIRM_MEETING','SELECTED_JOIN','N7_EXEC_OFFICE')
      AND NOT original ? 'rework' THEN
      LOOP
        SELECT value->>'to' INTO child_key FROM jsonb_array_elements(edges)
          WHERE value->>'from'=source_key AND NOT value ? 'rework' LIMIT 1;
        IF child_key IS NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        EXIT WHEN child_key=original->>'to';
        IF left(child_key,5)<>'node_' OR child_key=ANY(used) OR NOT nodes ? child_key
          OR nodes->child_key->>'kind' NOT IN ('task','parallel_fork')
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        used:=array_append(used,child_key);
        SELECT jsonb_agg(value) INTO edges FROM jsonb_array_elements(edges)
          WHERE value<>jsonb_build_object('from',source_key,'to',child_key);
        source_key:=child_key;
        IF nodes->source_key->>'kind'='parallel_fork' THEN
          SELECT array_agg(value->>'to') INTO child_keys FROM jsonb_array_elements(edges) WHERE value->>'from'=source_key;
          IF coalesce(cardinality(child_keys),0)<2 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
          join_key:=NULL;
          FOREACH child_key IN ARRAY child_keys LOOP
            IF left(child_key,5)<>'node_' OR child_key=ANY(used) OR nodes->child_key->>'kind' IS DISTINCT FROM 'task'
            THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
            used:=array_append(used,child_key);
            IF join_key IS NULL THEN
              SELECT value->>'to' INTO join_key FROM jsonb_array_elements(edges) WHERE value->>'from'=child_key LIMIT 1;
            END IF;
            IF left(join_key,5)<>'node_' OR join_key=ANY(used) OR nodes->join_key->>'kind' IS DISTINCT FROM 'parallel_join'
              OR NOT edges @> jsonb_build_array(jsonb_build_object('from',child_key,'to',join_key))
            THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
            SELECT jsonb_agg(value) INTO edges FROM jsonb_array_elements(edges)
              WHERE value NOT IN (jsonb_build_object('from',source_key,'to',child_key),jsonb_build_object('from',child_key,'to',join_key));
          END LOOP;
          used:=array_append(used,join_key);
          source_key:=join_key;
        END IF;
      END LOOP;
    END IF;
    original:=original||jsonb_build_object('from',source_key);
    IF NOT EXISTS(SELECT FROM jsonb_array_elements(edges) WHERE value=original)
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    SELECT jsonb_agg(value) INTO edges FROM jsonb_array_elements(edges) WHERE value<>original;
  END LOOP;
  IF edges IS NOT NULL OR cardinality(used)<>jsonb_array_length(NEW.snapshot->'nodes')
    OR EXISTS(SELECT FROM jsonb_array_elements(NEW.snapshot->'transitions') GROUP BY value HAVING count(*)>1)
  THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;

  FOR n IN SELECT value FROM jsonb_each(nodes) LOOP
    k:=n->>'node_key';
    IF left(k,5)='node_' AND (n->>'stage_code' IS DISTINCT FROM k OR coalesce((n->>'auto_advance_when_complete')::boolean,false))
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF n->>'kind' IN ('end','parallel_fork','parallel_join') THEN CONTINUE; END IF;
    role_key:=n#>>'{assignee_policy,id}';
    IF left(k,5)='node_' AND (
      role_key IS NULL OR role_key NOT IN ('warehouse_manager','internal_buyer')
      OR n->'assignee_policy' IS DISTINCT FROM jsonb_build_object('kind','role','id',role_key)
      -- An inserted task may collect form-builder fields, never overwrite a
      -- standard decision or a warehouse fact via a forged permission matrix.
      OR EXISTS(SELECT FROM jsonb_each_text(n->'field_permissions') p
        WHERE p.value NOT IN ('hidden','readonly') AND left(p.key,6)<>'field_')
      OR n->'allowed_actions' IS DISTINCT FROM '["submit"]'::jsonb OR n ?| ARRAY['role_permissions','form_bindings']
    ) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF role_key IS NOT NULL AND NOT EXISTS(
      SELECT FROM sys_user_role ur JOIN sys_user u ON u.id=ur.user_id JOIN sys_role r ON r.id=ur.role_id
      WHERE ur.role_id=role_key AND u.status='active' AND ur.deleted_at IS NULL
        AND u.deleted_at IS NULL AND r.deleted_at IS NULL FOR SHARE)
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    FOR f IN SELECT NULL::text AS category,n->>'form_version_id' AS version_id
      UNION ALL SELECT key,value FROM jsonb_each_text(n->'category_forms')
    LOOP
      IF (f.category IS NOT NULL AND NOT EXISTS(SELECT FROM biz_category WHERE id=f.category AND deleted_at IS NULL FOR SHARE))
        OR NOT EXISTS(
          SELECT FROM wf_form_version v JOIN wf_form_schema s ON s.id=v.schema_id
          WHERE v.id=f.version_id AND s.state='active' AND s.deleted_at IS NULL AND v.deleted_at IS NULL
            AND NOT EXISTS(SELECT FROM jsonb_object_keys(n->'field_permissions') AS field(k)
              WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(v.snapshot->'fields') x WHERE x->>'field_key'=field.k
                AND (left(n->>'node_key',5)<>'node_' OR n->'field_permissions'->>field.k IN ('readonly','hidden')
                  OR x->>'storage_target'='extra:'||field.k)))
          FOR SHARE OF s,v)
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    END LOOP;
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION selection_check_publish(),selection_keep_active() FROM PUBLIC;
CREATE TRIGGER selection_check_publish BEFORE INSERT ON wf_definition_version
  FOR EACH ROW WHEN (NEW.definition_id='standard-sample-v21') EXECUTE FUNCTION selection_check_publish();

ALTER FUNCTION stage_web_config_v1(text,text,jsonb) RENAME TO stage_web_config_before_selection;
CREATE FUNCTION stage_web_config_v1(uid text,op text,body jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE answer jsonb;
BEGIN
  IF op='excel.workflow.options' THEN
    IF current_setting('senche.client_scope',true) IS DISTINCT FROM 'web'
      OR NOT EXISTS(SELECT FROM stage_sample_grants(uid,'workflow:def:manage'))
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'schemaId',s.id,'name',s.name,
      'number',v.number,'snapshot',v.snapshot) ORDER BY s.name,v.number DESC),'[]')
      FROM wf_form_version v JOIN wf_form_schema s ON s.id=v.schema_id
      WHERE s.deleted_at IS NULL AND s.state='active' AND v.deleted_at IS NULL AND v.snapshot ? 'fields'
        AND (NOT body ? 'ids' OR body->'ids' ? v.id));
  END IF;
  answer:=stage_web_config_before_selection(uid,op,body);
  IF op='excel.workflow.detail' AND body->>'id'='standard-sample-v21' THEN
    answer:=answer||jsonb_build_object(
      'hasDraftChanges',(answer->'draft') IS DISTINCT FROM (SELECT v.snapshot FROM wf_definition d
          JOIN wf_definition_version v ON v.id=d.active_version_id WHERE d.id=body->>'id'),
      'roleCounts',(SELECT jsonb_object_agg(id,total) FROM (
         SELECT r.id,count(u.id) AS total FROM sys_role r
           LEFT JOIN sys_user_role ur ON ur.role_id=r.id AND ur.deleted_at IS NULL
           LEFT JOIN sys_user u ON u.id=ur.user_id AND u.deleted_at IS NULL AND u.status='active'
           WHERE r.deleted_at IS NULL GROUP BY r.id) counts),
      'inFlight',(SELECT count(*) FROM wf_instance i JOIN wf_definition_version v ON v.id=i.definition_version_id
         WHERE v.definition_id=body->>'id' AND i.status='active' AND i.deleted_at IS NULL));
  END IF;
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION stage_web_config_v1(text,text,jsonb) FROM PUBLIC;
