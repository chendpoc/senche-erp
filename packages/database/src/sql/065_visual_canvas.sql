ALTER FUNCTION stage_sample_workspace_v1(text,jsonb) RENAME TO stage_sample_workspace_legacy_v1;

CREATE FUNCTION stage_sample_workspace_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  result jsonb;
  instance_id text;
  definition jsonb;
  nodes jsonb;
BEGIN
  result:=stage_sample_workspace_legacy_v1(uid,input);
  instance_id:=result->'flow'->>'instanceId';
  IF instance_id IS NULL THEN RETURN result; END IF;
  SELECT v.snapshot INTO definition FROM wf_instance i JOIN wf_definition_version v ON v.id=i.definition_version_id
    WHERE i.id=instance_id AND i.deleted_at IS NULL;
  SELECT coalesce(jsonb_agg(coalesce(result->'flow'->'nodes'->((n.ord-1)::int),'{}'::jsonb) || jsonb_build_object(
    'layout',n.node->'layout',
    'formName',(SELECT s.name FROM wf_form_version fv JOIN wf_form_schema s ON s.id=fv.schema_id
      WHERE fv.id=n.node->>'form_version_id'),
    'assigneePolicy',n.node->'assignee_policy',
    'allowedActions',n.node->'allowed_actions') ORDER BY n.ord),'[]'::jsonb)
    INTO nodes FROM jsonb_array_elements(definition->'nodes') WITH ORDINALITY n(node,ord);
  RETURN jsonb_set(result,'{flow,nodes}',nodes);
END $$;
REVOKE ALL ON FUNCTION stage_sample_workspace_v1(text,jsonb) FROM PUBLIC;
