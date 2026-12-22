SET LOCAL search_path=senche,pg_catalog,pg_temp;
-- Each database has a single gateway_workspace. Versions are immutable.
CREATE TABLE dossier_template (
  revision integer PRIMARY KEY, fields jsonb NOT NULL, grants jsonb NOT NULL,
  author text REFERENCES sys_user, at_time timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE dossier_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enabled boolean NOT NULL DEFAULT false, roster bigint NOT NULL DEFAULT 0
);
INSERT INTO dossier_state DEFAULT VALUES;
CREATE TABLE dossier_record (
  sid text PRIMARY KEY REFERENCES biz_sample, revision integer NOT NULL DEFAULT 1,
  vals jsonb NOT NULL DEFAULT '{}', decisions jsonb NOT NULL DEFAULT '{}',
  round_id uuid, completed boolean NOT NULL DEFAULT false, CHECK(NOT completed OR round_id IS NOT NULL)
);
CREATE TABLE dossier_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor text REFERENCES sys_user, request_key text NOT NULL, sid text REFERENCES biz_sample,
  template integer REFERENCES dossier_template, payload jsonb NOT NULL,
  before_data jsonb, at_time timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(actor,request_key)
);
REVOKE ALL ON dossier_template,dossier_record,dossier_state,dossier_event FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO dossier_template(revision,fields,grants) VALUES(1,$json$
[{"group": "basic", "key": "name", "label": "产品名称", "required": true, "type": "text"},
{"group": "basic", "key": "product_parameters", "label": "产品参数", "required": true, "type": "text"},
{"group": "basic", "key": "tracking_number", "label": "快递单号", "required": false, "type": "text"},
{"group": "basic", "key": "storage_requirements", "label": "存储要求", "required": false, "type": "text"},
{"group": "basic", "key": "content_weight_kg", "label": "内容物重量（kg）", "required": false, "type": "number", "family": "food"},
{"group": "basic", "key": "shelf_life_days", "label": "保质期（天）", "required": false, "type": "number", "family": "food"},
{"group": "basic", "key": "expires", "label": "到期日期", "required": false, "type": "date", "family": "food"},
{"group": "basic", "key": "picture", "label": "产品图片", "required": false, "type": "image"},
{"group": "basic", "key": "memo", "label": "补充说明", "required": false, "type": "text"},
{"group": "qualification", "key": "supplier", "label": "工厂名称", "required": true, "type": "text"},
{"group": "qualification", "key": "endorsement", "label": "工厂背书", "required": false, "type": "text"},
{"group": "qualification", "key": "license", "label": "营业执照或工厂实拍", "required": true, "type": "file"},
{"group": "qualification", "key": "organization_code", "label": "组织机构代码", "required": false, "type": "text"},
{"group": "qualification", "key": "capacity", "label": "产能", "required": false, "type": "text"},
{"group": "qualification", "key": "contact", "label": "工厂负责人", "required": false, "type": "text"},
{"group": "qualification", "key": "factory_address", "label": "工厂地址", "required": false, "type": "text"},
{"group": "qualification", "key": "factory_track", "label": "快递单号", "required": false, "type": "text"},
{"group": "qualification", "key": "packaging_days", "label": "包材时间（天）", "required": false, "type": "number"},
{"group": "qualification", "key": "production_days", "label": "大货时间（天）", "required": false, "type": "number"},
{"group": "qualification", "key": "supplier_risk_free", "label": "供应商风险", "required": true, "type": "select", "options": {"yes": "无风险", "no": "有风险"}},
{"group": "qualification", "key": "risk_reason", "label": "哪里有风险？", "required": true, "type": "text", "when": "supplier_risk_free", "equals": "no"},
{"group": "qualification", "key": "credentials_complete", "label": "供应商资质", "required": true, "type": "select", "options": {"yes": "齐全", "no": "不齐全"}},
{"group": "qualification", "key": "factory_note", "label": "补充说明", "required": false, "type": "text"},
{"group": "pricing", "key": "buyer_bom_file", "label": "食品BOM报价表", "required": true, "type": "excel", "family": "food"},
{"group": "pricing", "key": "other_bom_file", "label": "非食品BOM报价表", "required": true, "type": "excel", "family": "other"},
{"group": "pricing", "key": "buyer_quoted_price", "label": "参考报价（元）", "required": false, "type": "number"},
{"group": "pricing", "key": "price_note", "label": "补充说明", "required": false, "type": "text"},
{"group": "quality", "key": "quality_result", "label": "是否合格", "required": true, "type": "select", "options": {"yes": "合格", "no": "不合格"}},
{"group": "quality", "key": "quality_report", "label": "品控报告", "required": true, "type": "file"},
{"group": "quality", "key": "quality_notes", "label": "补充说明", "required": false, "type": "text"},
{"group": "factory", "key": "qc_passed", "label": "是否合格", "required": true, "type": "select", "options": {"yes": "合格", "no": "不合格"}},
{"group": "factory", "key": "inspection_report", "label": "验厂报告", "required": true, "type": "file"},
{"group": "factory", "key": "qc_failure_reason", "label": "补充说明", "required": false, "type": "text"},
{"group": "product", "key": "design_drawings", "label": "设计图", "required": true, "type": "file"},
{"group": "product", "key": "design_notes", "label": "补充说明", "required": false, "type": "text"},
{"group": "logistics", "key": "logistics_supplement", "label": "仓配附件", "required": true, "type": "file"},
{"group": "logistics", "key": "logistics_notes", "label": "补充说明", "required": false, "type": "text"},
{"group": "order", "key": "order_decision", "label": "是否下单", "required": true, "type": "select", "options": {"order": "已下单", "decline": "未下单"}},
{"group": "order", "key": "ceo_notes", "label": "补充说明", "required": false, "type": "text"}]
$json$,'{"internal_buyer":{"basic":2,"qualification":2,"pricing":2},"external_buyer":{"basic":2,"qualification":2,"pricing":2},"quality_control":{"quality":2,"factory":2},"pricing_food":{"pricing":2},"pricing_nonfood":{"pricing":2}}');

CREATE FUNCTION dossier_family(cid text) RETURNS text LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
 WITH RECURSIVE path AS (
   SELECT id,parent_id,name FROM biz_category WHERE id=cid UNION
   SELECT c.id,c.parent_id,c.name FROM biz_category c JOIN path p ON p.parent_id=c.id
 ) SELECT CASE WHEN cid ~ '^initial-category-1(-|$)' OR EXISTS(SELECT FROM path WHERE btrim(name) IN ('食品','食品饮料','食品与饮料','食品及饮料')) THEN 'food' ELSE 'other' END
$$;
-- Creation and migrated records share one projection. Explicit dossier values,
-- including cleared keys, take precedence over the original material columns.
CREATE FUNCTION dossier_material(data jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object(
   'memo',data->'remarks','picture',data#>'{product_images,0}',
   'endorsement',data->'factory_endorsement','capacity',data->'factory_capacity',
   'license',data#>'{factory_credentials,0}')) || data
$$;
REVOKE ALL ON FUNCTION dossier_material(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION dossier_seed() RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $$
BEGIN
  INSERT INTO dossier_record(sid,vals,decisions,round_id)
  SELECT s.id,
    CASE WHEN dossier_family(s.category_id)='other' AND data ? 'buyer_bom_file'
      THEN (data-'buyer_bom_file')||jsonb_build_object('other_bom_file',data->'buyer_bom_file') ELSE data END,
    jsonb_strip_nulls(jsonb_build_object('qa',hist.qa,'bid',hist.bid,'note',data->>'meeting_feedback',
      'decision',CASE hist.decision WHEN 'selected' THEN '定品' WHEN 'keep_sample' THEN '留样' WHEN 'eliminated' THEN '淘汰' END)),
    CASE WHEN w.current_node_key='N5_PRODUCT_MEETING' AND s.archived_at IS NULL THEN gen_random_uuid() END
  FROM biz_sample s LEFT JOIN wf_instance w ON w.sample_id=s.id AND w.configured_flow AND w.deleted_at IS NULL
  CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_object_agg(key,content),'{}'::jsonb) AS notes FROM (
      SELECT DISTINCT ON(kind) CASE kind WHEN 'bom' THEN 'price_note' WHEN 'design' THEN 'design_notes' WHEN 'risk' THEN 'custom_legacy_risk' END AS key,content
      FROM preparation_form WHERE sample_id=s.id AND kind IN ('bom','design','risk') ORDER BY kind,revision DESC
    ) latest
  ) prep
  CROSS JOIN LATERAL (
    SELECT jsonb_object_agg(k.key,k.value ORDER BY b.sample_version,b.id) AS fields
    FROM wf_form_submission b JOIN wf_task t ON t.id=b.task_id
    CROSS JOIN LATERAL jsonb_each(b.values_json) k
    WHERE t.instance_id=w.id AND t.deleted_at IS NULL AND b.deleted_at IS NULL
      AND b.form_version_id IN ('standard-sample-form/1','standard-sample-form/3','standard-sample-form/4')
      AND b.action_type NOT IN ('reject','skip') AND k.key NOT IN ('snapshot','skippedNodes','returnNodeKeys')
  ) standard
  CROSS JOIN LATERAL (SELECT dossier_material(prep.notes||s.extra_data||
    coalesce(selection_form_values(w.id)->'$standard','{}')||coalesce(standard.fields,'{}')) data) v
  LEFT JOIN LATERAL (
    SELECT (array_agg(CASE WHEN b.action_type='approve' THEN '通过' END ORDER BY b.sample_version DESC,b.created_at DESC,b.id DESC)
        FILTER(WHERE t.node_id='N3_SAMPLE_AUDIT' AND b.action_type IN ('approve','reject','return','rework'))) [1] qa,
      (array_agg(CASE WHEN b.action_type='approve' THEN '通过' END ORDER BY b.sample_version DESC,b.created_at DESC,b.id DESC)
        FILTER(WHERE t.node_id='N4_PRE_PRICING' AND b.action_type IN ('approve','reject','return','rework'))) [1] bid,
      (array_agg(b.values_json->>'product_decision' ORDER BY b.sample_version DESC,b.created_at DESC,b.id DESC)
        FILTER(WHERE t.node_id IN ('N5_PRODUCT_MEETING','END_KEEP') AND b.values_json->>'product_decision' IN ('selected','keep_sample','eliminated'))) [1] decision
    FROM wf_form_submission b JOIN wf_task t ON t.id=b.task_id WHERE t.instance_id=w.id AND b.deleted_at IS NULL
  ) hist ON true
  WHERE s.deleted_at IS NULL ON CONFLICT DO NOTHING;
END $$;
CREATE FUNCTION dossier_rights(uid text,roles text[],s biz_sample,cfg dossier_template) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,senche,pg_temp AS $$
 SELECT jsonb_object_agg(g,CASE
   WHEN stage_sample_blind(uid,s.id) AND g NOT IN ('quality','factory') THEN 0
   WHEN roles && ARRAY['warehouse_manager','super_admin'] THEN 2
   ELSE coalesce((SELECT max((cfg.grants#>>ARRAY[r,g])::int) FROM unnest(roles) r),0) END)
 FROM unnest(ARRAY['basic','qualification','pricing','quality','factory','product','logistics','order']) g
$$;
CREATE FUNCTION dossier_fields(fields jsonb,rights jsonb,family text,vals jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,senche,pg_temp AS $$
 SELECT coalesce(jsonb_agg(f ORDER BY n),'[]') FROM jsonb_array_elements(fields) WITH ORDINALITY a(f,n)
 WHERE (rights->>(f->>'group'))::int>0 AND (NOT f?'family' OR f->>'family'=family)
 AND (NOT f?'when' OR vals->>(f->>'when')=f->>'equals')
$$;

CREATE FUNCTION dossier_view(uid text,roles text[],s biz_sample,d dossier_record,cfg dossier_template,details boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  rights jsonb:=dossier_rights(uid,roles,s,cfg);
  family text:=dossier_family(s.category_id);
  vals jsonb:=coalesce(d.vals,dossier_material(s.extra_data))||jsonb_build_object('name',s.name,'supplier',s.supplier,'tracking_number',s.tracking_number);
  visible jsonb:=dossier_fields(cfg.fields,rights,family,vals);
  admin boolean:=roles && ARRAY['warehouse_manager','super_admin'] AND NOT stage_sample_blind(uid,s.id);
  missing jsonb; shown jsonb; files jsonb; answer jsonb; history jsonb:='[]';
BEGIN
  SELECT coalesce(jsonb_agg(f->>'key') FILTER(WHERE f->>'required'='true' AND coalesce(btrim(vals->>(f->>'key')),'')=''),'[]'),
    coalesce(jsonb_object_agg(f->>'key',vals->(f->>'key')),'{}')
  INTO missing,shown FROM jsonb_array_elements(visible) f;
  answer:=jsonb_build_object('id',s.id,'name',s.name,'code',s.code,'family',family,'category',s.category_id,
    'owner',CASE WHEN NOT stage_sample_blind(uid,s.id) THEN (SELECT name FROM sys_user WHERE id=s.owner_id) END,'admin',admin AND s.archived_at IS NULL,
    'stock',(SELECT count(*) FROM biz_sample_unit WHERE sample_id=s.id AND status='stored' AND deleted_at IS NULL),
    'received',(SELECT coalesce(sum(quantity),0) FROM biz_receipt_batch WHERE sample_id=s.id AND state<>'voided'),
    'revision',coalesce(d.revision,0),'version',s.version,'template',cfg.revision,
    'round',CASE WHEN admin THEN d.round_id END,'done',admin AND coalesce(d.completed,false),
    'decisions',CASE WHEN admin THEN coalesce(d.decisions,'{}') ELSE '{}'::jsonb END,
    'missing',missing,'expires',shown->'expires');
  IF NOT details THEN RETURN answer; END IF;
  IF admin THEN
    WITH snapshots AS (
      SELECT e.*, lead(e.before_data,1,to_jsonb(d)) OVER (ORDER BY e.id) AS subsequent
      FROM dossier_event e WHERE e.sid=s.id
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('at',e.at_time,'actor',u.name,
      'op',e.payload->>'op','value',e.payload->>'value','group',e.payload->>'group',
      'previous',(SELECT coalesce(jsonb_agg(jsonb_build_object(
        'label',f->>'label','fileKey',CASE WHEN f->>'type' IN ('image','file','excel') THEN old_val END,
        'text',CASE WHEN f->>'type' NOT IN ('image','file','excel') THEN coalesce(f#>>ARRAY['options',old_val],old_val) END
      ) ORDER BY pos),'[]') FROM jsonb_array_elements(t.fields) WITH ORDINALITY fields(f,pos)
      CROSS JOIN LATERAL (SELECT e.before_data#>>ARRAY['vals',f->>'key'] AS old_val) x
      WHERE e.payload->>'op' IN ('save','category') AND nullif(old_val,'') IS NOT NULL
        AND old_val IS DISTINCT FROM (e.subsequent#>>ARRAY['vals',f->>'key'])))
      ORDER BY e.id DESC),'[]') INTO history
    FROM snapshots e JOIN sys_user u ON u.id=e.actor JOIN dossier_template t ON t.revision=e.template;
    -- Original intake checks remain read-only and never become a review decision.
    SELECT history || coalesce(jsonb_agg(jsonb_build_object(
      'at',b.created_at,'actor',u.name,'op','intakeCheck','previous',jsonb_build_array(
        jsonb_build_object('label','核验内容','text',b.values_json->>'field_text'),
        jsonb_build_object('label','核验附件','fileKey',b.values_json->>'field_file')))
      ORDER BY b.created_at DESC,b.id),'[]') INTO history
    FROM wf_instance w JOIN wf_task t ON t.instance_id=w.id
    JOIN wf_bound_submission b ON b.task_id=t.id JOIN sys_user u ON u.id=b.actor_id
    WHERE w.sample_id=s.id AND w.deleted_at IS NULL AND w.configured_flow
      AND t.node_id='N2_WAREHOUSE_IN' AND b.values_json<>'{}';
  END IF;
  SELECT coalesce(jsonb_object_agg(m.object_key,jsonb_build_object('mime',m.mime,'name',coalesce(m.original_name,'附件'))),'{}')
    INTO files FROM biz_material_upload m WHERE m.sample_id=s.id AND m.status='ready'
    AND (EXISTS(SELECT FROM jsonb_array_elements(history) h, jsonb_array_elements(h->'previous') a
          WHERE a->>'fileKey'=m.object_key)
      OR EXISTS(SELECT FROM jsonb_array_elements(visible) f WHERE f->>'type' IN ('image','file','excel') AND shown->>(f->>'key')=m.object_key));
  RETURN answer||jsonb_build_object('rights',rights,'values',shown,'files',files,'archived',s.archived_at IS NOT NULL,
    'fields',(SELECT coalesce(jsonb_agg(CASE WHEN f->>'type'='select' AND shown->>(f->>'key') IS NOT NULL
          AND NOT (f->'options')?(shown->>(f->>'key')) THEN
        f||jsonb_build_object('previousLabel',coalesce((
          SELECT a#>>ARRAY['options',shown->>(f->>'key')] FROM dossier_template t,jsonb_array_elements(t.fields) a
          WHERE a->>'key'=f->>'key' AND a->>'group'=f->>'group' AND (a->'options')?(shown->>(f->>'key'))
          ORDER BY t.revision DESC LIMIT 1),'原选项已停用'))
        ELSE f END ORDER BY n),'[]') FROM jsonb_array_elements(cfg.fields) WITH ORDINALITY t(f,n)
      WHERE (rights->>(f->>'group'))::int>0 AND (NOT f?'family' OR f->>'family'=family)),
    'history',history);
END $$;

CREATE FUNCTION dossier_run(uid text,roles text[],sid_arg text,p jsonb,k text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $$
DECLARE
  op text:=p->>'op'; g text:=p->>'group'; val text:=p->>'value';
  admin boolean:=roles && ARRAY['warehouse_manager','super_admin'];
  cfg dossier_template; s biz_sample; d dossier_record; prev dossier_event;
  current_roster bigint; rights jsonb; changes jsonb; f jsonb; item record; prior jsonb;
  result jsonb; fam text; affected jsonb; file_type text;
BEGIN
  IF uid IS NULL OR roles IS NULL OR op IS NULL OR jsonb_typeof(p)<>'object' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT (SELECT enabled FROM dossier_state) THEN RETURN '{"enabled":false}'; END IF;
  IF op IN ('config','publish') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF op NOT IN ('detail','list','preview') THEN
    IF k IS NULL OR k !~ '^[a-zA-Z0-9._:-]{1,128}$' THEN RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(uid||':'||k,4));
    IF op='clear' THEN PERFORM pg_advisory_xact_lock(78401109);
    ELSE PERFORM pg_advisory_xact_lock_shared(78401109); END IF;
    SELECT * INTO prev FROM dossier_event e WHERE e.actor=uid AND e.request_key=k;
    IF FOUND AND (prev.payload<>p OR coalesce(prev.sid,'_')<>sid_arg) THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
  END IF;
  SELECT * INTO cfg FROM dossier_template WHERE author IS NULL ORDER BY revision DESC LIMIT 1;
  SELECT roster INTO current_roster FROM dossier_state;
  IF op='list' AND p->>'view'='mode' THEN RETURN '{"enabled":true}'; END IF;
  -- The existing mini library filters its snapshot locally. Only send supplementary labels.
  IF op='list' AND p->>'view'='library' THEN
    SELECT jsonb_build_object('enabled',true,'admin',admin AND NOT stage_sample_blind(uid),
      'labels',coalesce(jsonb_object_agg(j->>'id',jsonb_build_object(
        'decisions',j->'decisions','listed',j->>'round' IS NOT NULL,'done',j->'done',
        'missing',jsonb_array_length(j->'missing'),'expires',j->'expires',
        'received',j->'received','stock',j->'stock')),'{}'))
    INTO result FROM (
      SELECT dossier_view(uid,roles,x,r,cfg,false) j FROM biz_sample x LEFT JOIN dossier_record r ON r.sid=x.id
      WHERE x.deleted_at IS NULL AND x.archived_at IS NULL AND stage_sample_visible(uid,x,'sample:list:view')
      OFFSET 0
    ) rows;
    RETURN result;
  END IF;
  IF op='list' THEN
    WITH records AS MATERIALIZED (
      SELECT dossier_view(uid,roles,x,r,cfg,false) j,x.updated_at FROM biz_sample x LEFT JOIN dossier_record r ON r.sid=x.id
      WHERE x.deleted_at IS NULL AND x.archived_at IS NULL AND stage_sample_visible(uid,x,'sample:list:view')
        AND (coalesce(p->>'q','')='' OR position(lower(p->>'q') in lower(concat_ws(' ',x.name,x.code,x.product_code)))>0)
    ), filtered AS (
      SELECT * FROM records WHERE
      (coalesce(p->>'roster','')='' OR (j->>'round' IS NOT NULL AND (p->>'roster'='all' OR j->>'done'=p->>'roster')))
      AND (coalesce(p->>'missing','')='' OR (jsonb_array_length(j->'missing')>0)::text=p->>'missing')
      AND (coalesce(p->>'stock','')='' OR ((j->>'stock')::int>0)::text=p->>'stock')
      AND (coalesce(p->>'received','')='' OR ((j->>'received')::int>0)::text=p->>'received')
      AND (coalesce(p->>'expiry','')='' OR CASE WHEN j->>'expires' ~ '^\d{4}-\d\d-\d\d$' THEN
        CASE WHEN (j->>'expires')::date<current_date THEN 'expired' WHEN (j->>'expires')::date<=current_date+30 THEN 'soon' ELSE 'ok' END END=p->>'expiry')
      AND NOT EXISTS(SELECT FROM jsonb_each_text(coalesce(p->'decisions','{}')) q
        WHERE q.key NOT IN ('qa','bid','decision') OR (q.value<>'' AND coalesce(j#>>ARRAY['decisions',q.key],'pending')<>q.value))
    ) SELECT jsonb_build_object('enabled',true,'revision',current_roster,'admin',admin AND NOT stage_sample_blind(uid),
      'total',(SELECT count(*) FROM filtered),'listed',(SELECT count(*) FROM records WHERE j->>'round' IS NOT NULL),
      'finished',(SELECT count(*) FROM records WHERE j->>'round' IS NOT NULL AND j->>'done'='true'),
      'rows',coalesce((SELECT jsonb_agg(j) FROM (SELECT j FROM filtered ORDER BY updated_at DESC,j->>'id'
        LIMIT 30 OFFSET greatest(0,coalesce((p->>'page')::int,1)-1)*30) page),'[]')) INTO result;
    RETURN result;
  END IF;
  IF op='clear' THEN
    IF NOT admin OR stage_sample_blind(uid) OR sid_arg<>'_' THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF prev.id IS NOT NULL THEN RETURN '{"saved":true}'; END IF;
    IF current_roster::text IS DISTINCT FROM p->>'revision' THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
    IF EXISTS(SELECT FROM dossier_record r JOIN biz_sample x ON x.id=r.sid WHERE round_id IS NOT NULL
      AND (NOT stage_sample_visible(uid,x,'sample:list:view') OR stage_sample_blind(uid,x.id))) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    SELECT jsonb_object_agg(sid,round_id) INTO prior FROM dossier_record WHERE round_id IS NOT NULL;
    UPDATE dossier_record SET round_id=NULL,completed=false,revision=revision+1 WHERE round_id IS NOT NULL;
    UPDATE dossier_state SET roster=roster+1;
    INSERT INTO dossier_event(actor,request_key,template,payload,before_data) VALUES(uid,k,cfg.revision,p,prior);
    RETURN '{"saved":true}';
  END IF;
  SELECT * INTO s FROM biz_sample WHERE id=sid_arg;
  IF NOT FOUND OR NOT stage_sample_visible(uid,s,'sample:list:view') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF op NOT IN ('detail','preview') THEN
    SELECT * INTO s FROM biz_sample WHERE id=sid_arg FOR UPDATE;
    IF s.archived_at IS NOT NULL OR NOT stage_sample_visible(uid,s,'sample:list:view') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  END IF;
  SELECT * INTO d FROM dossier_record WHERE sid=s.id;
  IF op='detail' THEN RETURN dossier_view(uid,roles,s,d,cfg,true)||'{"enabled":true}'; END IF;
  IF op<>'save' AND (NOT admin OR stage_sample_blind(uid,s.id)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  rights:=dossier_rights(uid,roles,s,cfg);
  IF op='save' AND (rights->>g)::int IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF prev.id IS NOT NULL THEN RETURN '{"saved":true}'; END IF;
  IF op IN ('preview','category') THEN
    IF NOT EXISTS(SELECT FROM biz_category WHERE id=val AND deleted_at IS NULL) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    SELECT coalesce(jsonb_agg(a),'[]') INTO affected FROM jsonb_array_elements(cfg.fields) a
      WHERE a->>'family'=dossier_family(s.category_id) AND a->>'family'<>dossier_family(val) AND nullif(coalesce(d.vals,dossier_material(s.extra_data))->>(a->>'key'),'') IS NOT NULL;
    IF op='preview' THEN RETURN jsonb_build_object('affected',affected); END IF;
  END IF;
  IF p->>'revision' IS DISTINCT FROM coalesce(d.revision,0)::text OR p->>'version' IS DISTINCT FROM s.version::text
    OR p->>'template' IS DISTINCT FROM cfg.revision::text THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
  IF d.sid IS NULL THEN INSERT INTO dossier_record(sid,revision,vals) VALUES(s.id,0,dossier_material(s.extra_data)) RETURNING * INTO d; END IF;
  INSERT INTO dossier_event(actor,request_key,sid,template,payload,before_data)
    VALUES(uid,k,s.id,cfg.revision,p,to_jsonb(d)||jsonb_build_object('category',s.category_id,'name',s.name,'supplier',s.supplier,'tracking_number',s.tracking_number));
  IF op='save' THEN
    changes:=p->'changes';fam:=dossier_family(s.category_id);
    IF jsonb_typeof(changes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    FOR item IN SELECT * FROM jsonb_each(changes) LOOP
      SELECT a INTO f FROM jsonb_array_elements(dossier_fields(cfg.fields,rights,fam,d.vals||changes)) a WHERE a->>'key'=item.key AND a->>'group'=g;
      IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF item.value='null' OR item.value='""' THEN CONTINUE; END IF;
      val:=changes->>item.key;
      IF jsonb_typeof(item.value) NOT IN ('string','number') OR length(val)>4000
        OR (f->>'type'='select' AND NOT (f->'options')?val)
        OR (f->>'type'='number' AND val !~ '^[0-9]+([.][0-9]+)?$')
        OR (f->>'type'='date' AND (val !~ '^\d{4}-\d\d-\d\d$' OR val::date IS NULL))
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF f->>'type' IN ('file','image','excel') AND val IS DISTINCT FROM d.vals->>item.key THEN
        SELECT mime INTO file_type FROM biz_material_upload WHERE sample_id=s.id AND actor_id=uid AND object_key=val AND status='ready';
        IF NOT FOUND OR (f->>'type'='image' AND file_type NOT LIKE 'image/%') OR (f->>'type'='excel' AND file_type NOT IN
          ('application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      END IF;
    END LOOP;
    d.vals:=d.vals||changes;
    UPDATE biz_sample SET name=CASE WHEN changes?'name' THEN coalesce(nullif(btrim(changes->>'name'),''),'未命名样品') ELSE name END,
      supplier=CASE WHEN changes?'supplier' THEN changes->>'supplier' ELSE supplier END,
      tracking_number=CASE WHEN changes?'tracking_number' THEN nullif(changes->>'tracking_number','') ELSE tracking_number END,
      version=version+1,updated_at=now() WHERE id=s.id;
  ELSIF op='category' AND p->>'policy' IN ('keep','clear') THEN
    changes:='{}';
    IF p->>'policy'='clear' THEN
      SELECT coalesce(jsonb_object_agg(a->>'key',null::text),'{}') INTO changes FROM jsonb_array_elements(affected) a;
      d.vals:=d.vals||changes;
    END IF;
    UPDATE biz_sample SET category_id=val,extra_data=extra_data-ARRAY(SELECT jsonb_object_keys(changes)),version=version+1,updated_at=now() WHERE id=s.id;
  ELSIF (op IN ('qa','bid') AND val IN ('通过','不通过')) OR (op='decision' AND val IN ('定品','留样','淘汰')) OR (op='note' AND length(val)<=1000) THEN
    d.decisions:=d.decisions||jsonb_build_object(op,val);
    IF op='decision' THEN
      IF p?'note' AND length(p->>'note')<=1000 THEN d.decisions:=d.decisions||jsonb_build_object('note',p->>'note'); END IF;
      d.completed:=d.round_id IS NOT NULL;
    END IF;
  ELSIF op='remove' THEN d.round_id:=NULL;d.completed:=false;
  ELSIF op='add' OR (op='rejoin' AND d.decisions->>'decision'='留样') THEN
    IF d.round_id IS NULL OR (op='rejoin' AND d.completed) THEN d.round_id:=gen_random_uuid();d.completed:=false; END IF;
  ELSE RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF op IN ('remove','rejoin','add') OR (op='decision' AND d.completed) THEN UPDATE dossier_state SET roster=roster+1; END IF;
  UPDATE dossier_record SET vals=d.vals,decisions=d.decisions,round_id=d.round_id,completed=d.completed,revision=revision+1 WHERE sid=s.id;
  RETURN '{"saved":true}';
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_text_representation THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;

CREATE OR REPLACE FUNCTION public.senche_dossier_v1(workspace text,access_hash text,client text,app_id text,sid text,body jsonb,request_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $$
DECLARE principal jsonb; roles text[];
BEGIN
  PERFORM pg_advisory_xact_lock_shared(78401103);
  IF client='web' THEN principal:=stage_actor_v1(workspace,access_hash,'web');
  ELSIF client='miniprogram' THEN principal:=native_principal_v1(workspace,app_id,access_hash,NULL);
  ELSE RAISE EXCEPTION 'FORBIDDEN'; END IF;
  PERFORM set_config('senche.client_scope',client,true);
  roles:=ARRAY(SELECT DISTINCT a->>'role_id' FROM jsonb_array_elements(principal->'access') a);
  RETURN dossier_run(principal#>>'{user,id}',roles,sid,body,request_key);
END $$;
REVOKE ALL ON FUNCTION dossier_seed(),dossier_family(text),dossier_run(text,text[],text,jsonb,text),
 dossier_fields(jsonb,jsonb,text,jsonb),dossier_rights(text,text[],biz_sample,dossier_template),
 dossier_view(text,text[],biz_sample,dossier_record,dossier_template,boolean),
 public.senche_dossier_v1(text,text,text,text,text,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.senche_dossier_v1(text,text,text,text,text,jsonb,text) TO service_role;

-- Switch only after draining legacy clients. Keep legacy function bodies for rollback.
ALTER FUNCTION stage_inbound_review_v1(text,text,jsonb) RENAME TO dossier_old_inbound;
CREATE FUNCTION stage_inbound_review_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb;
BEGIN
 IF NOT (SELECT enabled FROM dossier_state) THEN RETURN dossier_old_inbound(uid,operation,input); END IF;
 IF operation='samples.submitReview' THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
 result:=stage_inbound_legacy_v1(uid,operation,input);
 RETURN result||jsonb_build_object('audit',jsonb_build_object('quantity',result->'quantity','state',result->'state','shelfId',input->>'shelfId'));
END $$;
REVOKE ALL ON FUNCTION stage_inbound_review_v1(text,text,jsonb) FROM PUBLIC;
