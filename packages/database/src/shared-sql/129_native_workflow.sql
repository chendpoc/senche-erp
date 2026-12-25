-- The mini program uses the shared database gateway. Derive the actor from the
-- same WeChat binding as senche_selection_v1, never from a client-supplied ID.
CREATE FUNCTION public.senche_native_workflow_v1(
  workspace text, app_id text, identity_hash text, operation text, input jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $rpc$
DECLARE
  principal jsonb; uid text; roles text[]; result jsonb; ctx jsonb;
  page_no integer; page_size integer; category text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(78401103);
  principal:=senche.native_principal_v1(workspace,app_id,identity_hash,NULL);
  uid:=principal#>>'{user,id}';
  PERFORM set_config('senche.client_scope','miniprogram',true);
  roles:=ARRAY(SELECT DISTINCT a->>'role_id' FROM jsonb_array_elements(principal->'access') a ORDER BY 1);
  IF operation IN ('workflow.listTasks','excel.listTemplates') THEN
    page_no:=coalesce((input->>'page')::int,1);
    page_size:=coalesce((input->>'pageSize')::int,30);
    IF page_no NOT BETWEEN 1 AND 1000000 OR page_size NOT BETWEEN 1 AND 100
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  END IF;
  IF operation='workflow.listTasks' THEN
    IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:list:view')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    category:=input->>'bucket';
    IF category NOT IN ('supplement','submit','approve','rework') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    -- Keep the task buckets and authorization in sync with listTasks and projectFlow.
    WITH actionable AS MATERIALIZED (
      SELECT t.id,t.created_at,s.id AS "sampleId",s.name AS "sampleName",s.code AS "sampleCode",
        t.node_id AS "nodeKey",n->>'title' AS title,t.status,s.version AS "expectedVersion",
        n->'allowed_actions' ? 'approve' AND stage_sample_visible(uid,s,'workflow:node:approve') AS approve,
        n->'allowed_actions' ? 'submit' AND stage_sample_visible(uid,s,'workflow:node:submit') AS submit,
        n->'allowed_actions' ? 'supplement' AND stage_sample_visible(uid,s,'sample:record:supplement') AS supplement,
        n->'allowed_actions' ? 'update' AND stage_sample_visible(uid,s,'sample:record:update') AS can_update
      FROM wf_task t JOIN wf_instance i ON i.id=t.instance_id
        JOIN wf_definition_version v ON v.id=i.definition_version_id
        JOIN biz_sample s ON s.id=i.sample_id
        CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n
      WHERE v.definition_id='standard-sample-v21' AND i.configured_flow AND i.status='active'
        AND i.deleted_at IS NULL AND s.archived_at IS NULL AND s.deleted_at IS NULL
        AND t.deleted_at IS NULL AND t.status IN ('active','ready','needs_rework')
        AND (t.assignee_user_id=uid OR t.assignee_role_id=ANY(roles))
        AND n->>'node_key'=t.node_id AND stage_sample_visible(uid,s,'sample:list:view')
        AND NOT coalesce(i.state->'skippedNodes' ? t.node_id,false)
        AND NOT (t.node_id='N2_WAREHOUSE_IN' AND coalesce(n->>'form_version_id','') LIKE 'standard-sample-form/%')
        AND (t.node_id NOT IN ('N8_CEO_APPROVE','END_KEEP','N4_CONFIRM_MEETING') OR 'warehouse_manager'=ANY(roles))
    ), classified AS (
      SELECT id,created_at,"sampleId","sampleName","sampleCode","nodeKey",title,status,"expectedVersion",
        CASE WHEN status='needs_rework' THEN 'rework'
          WHEN category='supplement' AND supplement THEN 'supplement' WHEN approve THEN 'approve'
          WHEN submit THEN 'submit' ELSE 'supplement' END AS bucket
      FROM actionable WHERE approve OR submit OR supplement OR can_update
    )
    SELECT coalesce(jsonb_agg(to_jsonb(r)-'created_at' ORDER BY r.created_at,r.id),'[]') INTO result
    FROM (SELECT * FROM classified WHERE category IS NULL OR bucket=category
      ORDER BY created_at,id LIMIT page_size+1 OFFSET (page_no-1)*page_size) r;
    RETURN result;
  END IF;
  IF NOT EXISTS(SELECT FROM jsonb_array_elements(principal->'access') a WHERE a->>'id'='excel:template:download')
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF operation='excel.listTemplates' THEN
    -- A single-sample picker offers only this member's actionable nodes from that frozen version.
    WITH eligible AS (
      SELECT DISTINCT i.definition_version_id,t.node_id,s.id
      FROM wf_task t JOIN wf_instance i ON i.id=t.instance_id JOIN biz_sample s ON s.id=i.sample_id
      WHERE i.status='active' AND i.configured_flow AND i.deleted_at IS NULL AND s.archived_at IS NULL
        AND t.deleted_at IS NULL AND t.status IN ('active','ready','needs_rework')
        AND (t.assignee_user_id=uid OR t.assignee_role_id=ANY(roles))
        AND (input->>'sampleId' IS NULL OR s.id=input->>'sampleId')
        AND stage_sample_visible(uid,s,'excel:template:download')
        AND NOT coalesce(i.state->'skippedNodes' ? t.node_id,false)
    )
    SELECT coalesce(jsonb_agg(r ORDER BY r.template_code),'[]') INTO result FROM (
      SELECT t.id,t.name,t.template_code,t.mode,t.layout AS layout_type,n.keys[1] AS target_node_key,
        jsonb_build_object('node_keys',n.keys[2:]) AS fields,
        (SELECT jsonb_object_agg(x->>'node_key',x->>'title') FROM jsonb_array_elements(v.snapshot->'nodes') x
          WHERE x->>'node_key'=ANY(n.keys)) AS node_names
      FROM biz_excel_template t JOIN wf_definition_version v ON v.id=t.workflow_version_id
        JOIN wf_definition d ON d.id=v.definition_id
        CROSS JOIN LATERAL (SELECT array_agg(k ORDER BY pos) AS keys FROM
          jsonb_array_elements_text(jsonb_build_array(t.target_node_key)||coalesce(t.fields->'node_keys','[]'))
            WITH ORDINALITY a(k,pos)
          JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') x ON x->>'node_key'=k
          WHERE (t.mode='batch_create' AND x->>'kind'='start' AND x->'allowed_actions' ? 'submit'
              AND input->>'sampleId' IS NULL AND d.active_version_id=v.id
              AND d.state='active' AND EXISTS(SELECT FROM stage_sample_grants(uid,'sample:record:create'))
              AND EXISTS(SELECT FROM stage_sample_grants(uid,'workflow:node:submit')))
            OR (((t.mode='batch_update' AND x->'allowed_actions' ? 'update')
              OR (t.mode='batch_supplement' AND (x->'allowed_actions' ? 'supplement'
                OR (t.id='warehouse_inbound_list' AND k<>t.target_node_key AND x->'allowed_actions' ? 'update'))))
              AND EXISTS(
              SELECT FROM eligible e JOIN biz_sample s ON s.id=e.id WHERE e.definition_version_id=v.id AND e.node_id=k
                AND stage_sample_visible(uid,s,CASE WHEN t.mode='batch_supplement' AND x->'allowed_actions' ? 'supplement'
                  THEN 'sample:record:supplement' ELSE 'sample:record:update' END)))) n
      WHERE t.enabled AND t.deleted_at IS NULL AND v.deleted_at IS NULL AND d.deleted_at IS NULL AND n.keys IS NOT NULL
      ORDER BY t.template_code LIMIT page_size+1 OFFSET (page_no-1)*page_size
    ) r;
    RETURN result;
  END IF;
  IF operation IN ('excel.templateExportContext','excel.recordTemplateExport') THEN
    ctx:=senche.excel_context_v1(uid,(input->'context')||'{"purpose":"export"}'::jsonb);
    -- The shared Excel helper includes Web-only roles. Validate the selected task again
    -- with the native principal, and use only its roles when projecting workbook fields.
    IF EXISTS(SELECT FROM jsonb_array_elements(ctx->'samples') x WHERE x->>'archived_at' IS NOT NULL
        OR coalesce(x#>'{instance,state,skippedNodes}' ? (ctx->>'nodeKey'),false) OR NOT EXISTS(
      SELECT FROM jsonb_array_elements(x->'tasks') t WHERE t->>'node_id'=ctx->>'nodeKey'
        AND (t->>'assignee_user_id'=uid OR t->>'assignee_role_id'=ANY(roles))))
      THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    ctx:=jsonb_set(ctx,'{roles}',to_jsonb(roles));
    IF ctx#>>'{wf,definition_id}'='standard-sample-v21' THEN
      ctx:=jsonb_set(ctx,'{samples}',coalesce((SELECT jsonb_agg(x||jsonb_build_object(
        'selection_values',selection_form_values(x#>>'{instance,id}')) ORDER BY x->>'id')
        FROM jsonb_array_elements(ctx->'samples') x),'[]'));
    END IF;
    IF operation='excel.templateExportContext' THEN
      RETURN ctx||jsonb_build_object('userId',uid,'stamp',md5(ctx::text));
    END IF;
    IF input->>'userId' IS DISTINCT FROM uid THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
    IF input->>'stamp' IS DISTINCT FROM md5(ctx::text) THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
    INSERT INTO biz_excel_file(id,actor_id,purpose,file_id,template_id,template_version)
      VALUES(gen_random_uuid(),uid,'template',input->>'fileId',ctx#>>'{t,id}',(ctx#>>'{t,version}')::int);
    INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES(gen_random_uuid(),uid,
      'excel.exportTemplate',ctx#>>'{t,id}',jsonb_build_object('total',input->'total','version',ctx#>'{t,version}'));
    RETURN '{}';
  END IF;
  RAISE EXCEPTION 'INVALID_ARGUMENT';
END
$rpc$;
REVOKE ALL ON FUNCTION public.senche_native_workflow_v1(text,text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_native_workflow_v1(text,text,text,text,jsonb) TO service_role;
