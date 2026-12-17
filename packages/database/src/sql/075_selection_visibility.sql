SET LOCAL search_path=senche,pg_catalog,pg_temp;
-- Preserve global restrictions for legacy tasks, unscoped operations and dedicated blind roles.
CREATE OR REPLACE FUNCTION stage_sample_blind(uid text,sid text) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT EXISTS(SELECT FROM sys_user_role WHERE user_id=uid AND deleted_at IS NULL
    AND role_id IN ('pricing_food','pricing_nonfood','quality_control'))
    OR EXISTS(SELECT FROM wf_instance i JOIN wf_task t ON t.instance_id=i.id
      WHERE (sid IS NULL OR i.sample_id=sid OR NOT EXISTS(
        SELECT FROM wf_definition_version v WHERE v.id=i.definition_version_id AND v.definition_id='standard-sample-v21'))
        AND i.deleted_at IS NULL AND t.deleted_at IS NULL AND t.node_id IN ('N6B_PRICING_BOM','N6C_QC_AUDIT')
        AND i.status IN ('active','in_progress','running') AND t.status IN ('active','pending','open','ready','needs_rework')
        AND (t.assignee_user_id=uid OR (t.assignee_user_id IS NULL AND t.assignee_role_id IN
          (SELECT role_id FROM sys_user_role WHERE user_id=uid AND deleted_at IS NULL))))
$$;
REVOKE ALL ON FUNCTION stage_sample_blind(text,text) FROM PUBLIC;

-- Keep the original grants and operation-specific guards, changing only the scope of each blind check.
DO $migration$
DECLARE fn regprocedure; src text; patched text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'stage_inventory_projection(biz_sample,text)'::regprocedure,
    'stage_before_selection_projection(biz_sample,text)'::regprocedure,
    'stage_sample_projection(biz_sample,text)'::regprocedure,
    'stage_inbound_legacy_v1(text,text,jsonb)'::regprocedure,
    'stage_inbound_review_v1(text,text,jsonb)'::regprocedure,
    'stage_inbound_preparation_decisions(text,text,jsonb)'::regprocedure,
    'stage_sample_workspace_legacy_v1(text,jsonb)'::regprocedure
  ] LOOP
    src:=pg_get_functiondef(fn);
    IF fn='stage_sample_workspace_legacy_v1(text,jsonb)'::regprocedure THEN
      patched:=replace(src,'stage_sample_blind(uid)','stage_sample_blind(uid,sample.id)');
    ELSE
      patched:=replace(src,'stage_sample_blind(uid)','stage_sample_blind(uid,s.id)');
    END IF;
    IF src=patched THEN RAISE EXCEPTION 'Missing blind check on %',fn; END IF;
    EXECUTE patched;
  END LOOP;
END $migration$;

-- External buyers can see the sequence, but no internal approval values, comments or identities.
ALTER FUNCTION stage_sample_workspace_v1(text,jsonb) RENAME TO stage_workspace_before_selection;
CREATE FUNCTION stage_sample_workspace_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  result:=stage_workspace_before_selection(uid,input);
  IF result->'sample' ? 'selectionStage' AND EXISTS(
    SELECT FROM sys_user_role WHERE user_id=uid AND deleted_at IS NULL AND role_id='external_buyer'
  ) THEN
    RETURN jsonb_set(result,'{timeline}',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id',item->'id','at',item->'at','action',item->'action','nodeKey',item->'nodeKey',
      'nodeTitle',item->'nodeTitle','detail','{}'::jsonb) ORDER BY ord)
      FROM jsonb_array_elements(result->'timeline') WITH ORDINALITY e(item,ord)),'[]'::jsonb));
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION stage_sample_workspace_v1(text,jsonb) FROM PUBLIC;
