SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Always derive both the account and the client from the authenticated session.
CREATE FUNCTION stage_can_review(uid text, sid text) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT EXISTS(SELECT FROM biz_sample s WHERE s.id=sid
      AND stage_sample_visible(uid,s,'sample:list:view'))
    AND EXISTS(SELECT FROM stage_sample_grants(uid,'sample:list:view')
      WHERE role_id IN ('warehouse_manager','super_admin'))
    AND NOT EXISTS(SELECT FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id
      WHERE ur.user_id=uid AND ur.deleted_at IS NULL AND r.deleted_at IS NULL AND r.id='external_buyer')
$$;

-- This payload is private to the projector. Only the requested stage includes submission values.
CREATE FUNCTION stage_review_facts(uid text, iid text, target text, history_page integer DEFAULT 1) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  definition_number integer; has_more boolean:=false;
  sid text; graph jsonb; masked boolean; tasks jsonb; submissions jsonb; schemas jsonb; files jsonb; refs jsonb;
BEGIN
  IF history_page IS NULL OR history_page NOT BETWEEN 1 AND 100000 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  SELECT i.sample_id,v.snapshot,v.number INTO sid,graph,definition_number FROM wf_instance i
    JOIN wf_definition_version v ON v.id=i.definition_version_id
    WHERE i.id=iid AND i.configured_flow AND i.deleted_at IS NULL;
  IF sid IS NULL OR NOT stage_can_review(uid,sid) THEN
    IF target IS NOT NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    RETURN NULL;
  END IF;
  masked:=stage_sample_blind(uid,sid);
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'node',t.node_id,'round',t.round,'status',t.status,
    'role',r.name,'assignee',CASE WHEN NOT masked THEN u.name END)
    ORDER BY t.created_at,t.id),'[]') INTO tasks
    FROM (
      -- All assignees created by one activation share the transaction timestamp.
      SELECT id,node_id,status,created_at,assignee_role_id,assignee_user_id,
        dense_rank() OVER (PARTITION BY node_id ORDER BY created_at) AS round
      FROM wf_task WHERE instance_id=iid AND deleted_at IS NULL
    ) t LEFT JOIN sys_role r ON r.id=t.assignee_role_id LEFT JOIN sys_user u ON u.id=t.assignee_user_id;
  IF target IS NOT NULL THEN
    IF NOT EXISTS(SELECT FROM jsonb_array_elements(graph->'nodes') n WHERE n->>'node_key'=target)
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.at DESC,h.ordinal DESC,h.id DESC),'[]') INTO submissions
    FROM (
      SELECT x.id,x.task_id,x.form_version_id,x.created_at AS at,x.action_type,x.source_client,
        x.sample_version AS ordinal, false AS extra,CASE WHEN NOT masked THEN u.name END actor,
        CASE WHEN NOT masked THEN x.comment END note,x.values_json-'snapshot' AS payload,coalesce(x.field_diffs,'[]') AS field_diffs,
        NULL::text AS incoming_from
      FROM wf_task t JOIN wf_form_submission x ON x.task_id=t.id LEFT JOIN sys_user u ON u.id=x.actor_id
      WHERE t.instance_id=iid AND t.node_id=target AND t.deleted_at IS NULL AND x.deleted_at IS NULL
      UNION ALL
      SELECT x.id,x.task_id,x.form_version_id,x.created_at,x.action_type,NULL,x.revision,true,
        CASE WHEN NOT masked THEN u.name END,NULL,x.values_json,coalesce(x.field_diffs,'[]'),NULL
      FROM wf_task t JOIN wf_bound_submission x ON x.task_id=t.id LEFT JOIN sys_user u ON u.id=x.actor_id
      WHERE t.instance_id=iid AND t.node_id=target AND t.deleted_at IS NULL
      UNION ALL
      -- A rejection belongs to its source task. Attach only its reason to the actual reopened
      -- destination in the same transaction, never the source payload, snapshot or diffs.
      SELECT x.id,dest.id,NULL,x.created_at,x.action_type,x.source_client,x.sample_version,false,
        CASE WHEN NOT masked THEN u.name END,CASE WHEN NOT masked THEN x.comment END,'{}'::jsonb,'[]'::jsonb,t.node_id
      FROM wf_task t JOIN wf_form_submission x ON x.task_id=t.id LEFT JOIN sys_user u ON u.id=x.actor_id
      JOIN LATERAL (
        SELECT d.id FROM wf_task d WHERE d.instance_id=iid AND d.node_id=target
          AND d.deleted_at IS NULL AND d.created_at=x.created_at ORDER BY d.id LIMIT 1
      ) dest ON true
      WHERE t.instance_id=iid AND t.node_id<>target AND t.deleted_at IS NULL AND x.deleted_at IS NULL
        AND x.action_type='reject' AND CASE
          WHEN jsonb_typeof(x.values_json->'returnNodeKeys')='array' THEN x.values_json->'returnNodeKeys' ? target
          ELSE EXISTS (SELECT FROM jsonb_array_elements(graph->'transitions') e
            WHERE e->>'from'=t.node_id AND e->>'to'=target AND e->>'rework'='true')
        END
      ORDER BY at DESC,ordinal DESC,id DESC LIMIT 21 OFFSET (history_page-1)*20
    ) h;
    has_more:=jsonb_array_length(submissions)>20;
    IF has_more THEN submissions:=submissions-20; END IF;
    SELECT coalesce(jsonb_object_agg(f.id,f.snapshot),'{}') INTO schemas FROM wf_form_version f
      WHERE f.id IN (SELECT b->>'form_version_id' FROM jsonb_array_elements(graph->'nodes') n
        CROSS JOIN LATERAL jsonb_array_elements(n->'form_bindings') b WHERE n->>'node_key'=target);
    IF NOT masked THEN
      -- Resolve only the sample's own current references, never an arbitrary historical id.
      SELECT jsonb_strip_nulls(jsonb_build_object('biz_category',CASE WHEN c.id IS NOT NULL
          THEN jsonb_build_object('id',c.id,'name',c.name) END,
        'biz_shelf',CASE WHEN h.id IS NOT NULL THEN jsonb_build_object('id',h.id,'name',h.name) END,
        'biz_supplier',CASE WHEN p.id IS NOT NULL THEN jsonb_build_object('id',p.id,'name',p.name) END,
        'sys_user',CASE WHEN u.id IS NOT NULL THEN jsonb_build_object('id',u.id,'name',u.name) END))
        INTO refs FROM biz_sample s LEFT JOIN biz_category c ON c.id=s.category_id
        LEFT JOIN biz_shelf h ON h.id=s.extra_data->>'shelf_id'
        LEFT JOIN biz_supplier p ON p.id=s.supplier_id LEFT JOIN sys_user u ON u.id=s.owner_id
        WHERE s.id=sid;
      -- Direct uploads carry a field binding instead of a material registration. Both
      -- paths still require the key to be in a visible current or submitted value.
      SELECT jsonb_object_agg(file_id,metadata) INTO files FROM (
        SELECT object_key AS file_id, jsonb_build_object('mime',mime,'bytes',bytes,'name',original_name) AS metadata
          FROM biz_material_upload WHERE sample_id=sid AND status='ready'
        UNION ALL
        SELECT a.file_id,jsonb_build_object('bytes',a.byte_size,'field',a.field_key)
          FROM wf_field_attachment a WHERE a.sample_id=sid AND a.node_key=target
            AND NOT EXISTS (SELECT FROM biz_material_upload m WHERE m.object_key=a.file_id)
        UNION ALL
        SELECT a.file_id,jsonb_build_object('bytes',a.byte_size,'field',a.field_key,
          'task',a.task_id,'form',a.form_version_id)
          FROM wf_bound_attachment a JOIN wf_task t ON t.id=a.task_id
          WHERE t.instance_id=iid AND t.node_id=target AND t.deleted_at IS NULL
            AND NOT EXISTS (SELECT FROM biz_material_upload m WHERE m.object_key=a.file_id)
      ) available;
    END IF;
    INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
      VALUES(gen_random_uuid(),uid,'workflow.reviewStage',sid,
        jsonb_build_object('instanceId',iid,'nodeKey',target,'client',current_setting('senche.client_scope',true)));
  END IF;
  RETURN jsonb_build_object('blind',masked,'tasks',tasks,'selected',target,
    'definitionNumber',definition_number,'historyPage',history_page,'hasMoreHistory',has_more,
    'refs',coalesce(refs,'{}'),'files',coalesce(files,'{}'),'submissions',coalesce(submissions,'[]'),'schemas',coalesce(schemas,'{}'));
END $$;

REVOKE ALL ON FUNCTION stage_can_review(text,text),stage_review_facts(text,text,text,integer)
  FROM PUBLIC,anon,authenticated;
