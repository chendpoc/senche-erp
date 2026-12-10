INSERT INTO sys_menu(id,parent_id,name,type,client_scope) VALUES
 ('audit:log:view','system','审计日志','menu','web'),
 ('audit:log:export','audit:log:view','导出审计日志','action','web') ON CONFLICT(id) DO NOTHING;
INSERT INTO sys_role_menu(id,role_id,menu_id)
SELECT r.id||'/'||m.id,r.id,m.id FROM sys_role r CROSS JOIN sys_menu m
WHERE r.id IN ('super_admin','warehouse_manager') AND m.id IN ('audit:log:view','audit:log:export')
ON CONFLICT(role_id,menu_id) DO NOTHING;

CREATE OR REPLACE FUNCTION stage_qrcode_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  scan text:=btrim(input->>'code');
  mode text:=coalesce(input->>'mode','normal');
  permission text;
  token text;
  s biz_sample;
  unit_id text;
  actions jsonb:='[]';
BEGIN
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR input-ARRAY['code','mode']<>'{}' OR
    coalesce(length(scan),0) NOT BETWEEN 1 AND 500 OR mode NOT IN ('normal','presentation') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  permission:=CASE mode WHEN 'normal' THEN 'sample:list:view' ELSE 'sample:presentation:view' END;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,permission)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF scan LIKE 'SENCHE:SQ1:%' THEN
    token:=substring(scan FROM '^SENCHE:SQ1:([0-9a-f]{32})$');
    IF token IS NULL THEN RAISE EXCEPTION 'QR_NOT_FOUND'; END IF;
    SELECT x.* INTO s FROM biz_sample x WHERE x.deleted_at IS NULL AND EXISTS(
      SELECT FROM gateway_warehouse_fragment f WHERE f.path='["root","sampleQrTokens"]' AND f.entry='/'||x.id AND f.body=to_jsonb(token));
  ELSIF mode='normal' THEN
    SELECT u.id INTO unit_id FROM biz_sample_unit u WHERE u.deleted_at IS NULL AND scan IN (u.product_code,u.qr_code);
    SELECT x.* INTO s FROM biz_sample x WHERE x.deleted_at IS NULL AND
      (x.id=coalesce((SELECT u.sample_id FROM biz_sample_unit u WHERE u.id=unit_id),'') OR
       (unit_id IS NULL AND scan IN (x.code,x.product_code,x.qr_code)));
  ELSE
    SELECT x.* INTO s FROM biz_sample x WHERE x.deleted_at IS NULL AND scan IN (x.code,x.product_code,x.qr_code);
  END IF;
  IF s.id IS NULL THEN RAISE EXCEPTION 'QR_NOT_FOUND'; END IF;
  IF NOT stage_sample_visible(uid,s,permission) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF mode='normal' THEN
    IF s.archived_at IS NULL AND stage_sample_visible(uid,s,'sample:record:update') THEN actions:=actions||'"edit"'::jsonb; END IF;
    IF s.archived_at IS NULL AND stage_sample_visible(uid,s,'inbound:receive') THEN actions:=actions||'"receive"'::jsonb; END IF;
    IF s.archived_at IS NULL AND stage_sample_visible(uid,s,'inbound:confirm') AND EXISTS(
      SELECT FROM biz_receipt_batch b WHERE b.sample_id=s.id AND b.state IN ('pending','late')) THEN actions:=actions||'"confirm"'::jsonb; END IF;
    IF s.archived_at IS NULL AND s.verified_at IS NULL AND stage_sample_visible(uid,s,'sample:record:update')
      AND EXISTS(SELECT FROM stage_sample_grants(uid,'sample:verify'))
      AND EXISTS(SELECT FROM biz_receipt_batch b WHERE b.sample_id=s.id AND b.state='confirmed') THEN actions:=actions||'"verify"'::jsonb; END IF;
  END IF;
  RETURN jsonb_build_object('available',true,'mode',mode,'kind',CASE WHEN unit_id IS NULL THEN 'sample' ELSE 'unit' END,
    'sample',stage_sample_projection(s,uid),'unitId',unit_id,'allowedActions',actions);
END $$;

CREATE OR REPLACE FUNCTION stage_audit_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  permission text:=CASE operation WHEN 'audit.list' THEN 'audit:log:view' WHEN 'audit.export' THEN 'audit:log:export' ELSE NULL END;
  page_no integer:=coalesce((input->>'page')::integer,1);
  page_size integer:=coalesce((input->>'pageSize')::integer,50);
  cap integer:=coalesce((input->>'limit')::integer,5000);
  rows_found jsonb;
  has_more boolean;
BEGIN
  IF permission IS NULL OR jsonb_typeof(input) IS DISTINCT FROM 'object' OR
    input-ARRAY['actorId','action','objectId','from','to','page','pageSize','limit']<>'{}' OR
    (operation='audit.list' AND (page_no NOT BETWEEN 1 AND 100000 OR page_size NOT BETWEEN 1 AND 200)) OR
    (operation='audit.export' AND cap NOT BETWEEN 1 AND 5000) OR
    (input ? 'from' AND input ? 'to' AND (input->>'from')::timestamptz>(input->>'to')::timestamptz)
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,permission) WHERE data_scope='ALL') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  WITH found AS (
    SELECT a.*,u.name actor_name FROM sys_audit_log a LEFT JOIN sys_user u ON u.id=a.actor_id
    WHERE a.deleted_at IS NULL AND (input->>'actorId' IS NULL OR a.actor_id=input->>'actorId')
      AND (input->>'action' IS NULL OR a.action=input->>'action')
      AND (input->>'objectId' IS NULL OR a.object_id=input->>'objectId')
      AND (input->>'from' IS NULL OR a.created_at>=(input->>'from')::timestamptz)
      AND (input->>'to' IS NULL OR a.created_at<(input->>'to')::timestamptz)
    ORDER BY a.created_at DESC,a.id
    LIMIT CASE WHEN operation='audit.export' THEN cap ELSE page_size+1 END
    OFFSET CASE WHEN operation='audit.export' THEN 0 ELSE (page_no-1)*page_size END
  ), numbered AS (SELECT *,row_number() OVER(ORDER BY created_at DESC,id) n FROM found)
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'actorId',actor_id,'actorName',actor_name,'action',action,
    'objectId',object_id,'detail',detail,'createdAt',created_at) ORDER BY n)
    FILTER(WHERE operation='audit.export' OR n<=page_size),'[]'),bool_or(operation='audit.list' AND n>page_size)
    INTO rows_found,has_more FROM numbered;
  IF operation='audit.export' THEN RETURN jsonb_build_object('rows',rows_found); END IF;
  RETURN jsonb_build_object('rows',rows_found,'page',page_no,'pageSize',page_size,'hasMore',coalesce(has_more,false));
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_text_representation THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;

REVOKE ALL ON FUNCTION stage_qrcode_v1(text,jsonb),stage_audit_v1(text,text,jsonb) FROM PUBLIC;
