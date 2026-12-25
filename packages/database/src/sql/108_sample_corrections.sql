SET LOCAL search_path=senche,pg_catalog,pg_temp;
DO $migration$
DECLARE
  src text:=pg_get_functiondef('public.senche_selection_v1(text,text,text,text,text,jsonb,text,text,jsonb)'::regprocedure);
  before_patch text:=src;
BEGIN
  src:=replace(src,$old$jsonb_agg(to_jsonb(t) ORDER BY node_id) FROM wf_task t WHERE instance_id=i.id
          AND deleted_at IS NULL AND status IN ('active','ready','needs_rework')$old$,
    $new$jsonb_agg(to_jsonb(t) ORDER BY node_id,created_at DESC,id DESC) FROM wf_task t WHERE instance_id=i.id
          AND deleted_at IS NULL AND status IN ('active','ready','needs_rework','completed')$new$);
  IF src=before_patch THEN RAISE EXCEPTION 'Missing selection snapshot'; END IF;
  before_patch:=src;
  src:=replace(src,$old$    SELECT * INTO task FROM wf_task WHERE id=change->>'taskId' AND instance_id=i.id AND node_id=body->>'nodeKey'
      AND deleted_at IS NULL AND status IN ('active','ready','needs_rework')
      AND (assignee_user_id=uid OR roles ? assignee_role_id) FOR UPDATE;$old$,
    $new$    SELECT * INTO task FROM wf_task WHERE id=change->>'taskId' AND instance_id=i.id AND deleted_at IS NULL AND (
      (node_id=body->>'nodeKey' AND status IN ('active','ready','needs_rework')
        AND (assignee_user_id=uid OR roles ? assignee_role_id))
      OR (body->>'nodeKey' IN ('info_basic','info_qualification','info_pricing','info_quality','info_factory','info_product','info_logistics','info_order')
        AND act='update' AND roles ?| ARRAY['warehouse_manager','super_admin'] AND NOT stage_sample_blind(uid,sid)
        AND change->>'taskStatus'=status AND change->'state'=i.state
        AND change->>'currentNodeKey'=i.current_node_key AND change->>'status'=i.status
        AND change->'tasks'='[]' AND change->'returned'='[]' AND change->'completed'='[]')
    ) FOR UPDATE;$new$);
  IF src=before_patch THEN RAISE EXCEPTION 'Missing selection write check'; END IF;
  src:=replace(src,$old$  FOR f IN SELECT field FROM wf_form_version$old$,$new$
  IF left(body->>'nodeKey',5)='info_' AND NOT (body ? 'formVersionId') THEN
    FOR target IN SELECT value FROM jsonb_each_text(body->'payload')
      WHERE key IN ('buyer_bom_file','pricing_bom_file','quality_report','inspection_report','design_drawings','logistics_supplement')
        AND value IS NOT NULL LOOP
      IF NOT EXISTS(SELECT FROM biz_material_upload WHERE actor_id=uid AND sample_id=sid AND object_key=target AND status='ready')
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    END LOOP;
  END IF;
  FOR f IN SELECT field FROM wf_form_version$new$);
  EXECUTE src;
END $migration$;
