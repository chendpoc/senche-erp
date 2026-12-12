-- Select sample IDs with the Mini filters and reuse the existing XLSX projection.
CREATE FUNCTION senche.stage_mini_ledger_v1(uid text, operation text, input jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,senche,pg_temp SET jit=off AS $ledger$
DECLARE
  filters jsonb:=input->'query';
  scope text:=filters->>'scope';
  sample_id text:=nullif(filters->>'sampleId','');
  category_filter text:=nullif(filters->>'categoryId','');
  statuses text[];
  owners text[];
  shelves text[];
  start_date date;
  end_date date;
  mode text:=coalesce(nullif(filters->>'mode',''),'text');
  field text:=coalesce(nullif(filters->>'field',''),'name');
  needle text:=btrim(coalesce(filters->>'search',''));
  blind boolean:=stage_sample_blind(uid);
  cap constant integer:=500;
  match_total integer;
  match_ids jsonb;
  projected jsonb;
  selected jsonb;
  revision text;
BEGIN
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:export:xlsx')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF operation='excel.ledgerOptions' THEN
    IF input IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    RETURN (
      WITH RECURSIVE category_paths AS (
        SELECT c.id,c.name FROM biz_category c WHERE c.parent_id IS NULL AND c.deleted_at IS NULL
        UNION ALL
        SELECT c.id,p.name||' / '||c.name FROM biz_category c JOIN category_paths p ON p.id=c.parent_id
          WHERE c.deleted_at IS NULL
      ), visible AS (
        SELECT s.id,s.owner_id FROM biz_sample s WHERE s.deleted_at IS NULL AND s.archived_at IS NULL
          AND stage_sample_visible(uid,s,'sample:export:xlsx')
      )
      SELECT jsonb_build_object('blind',blind,
        'categories',coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.name,c.id) FROM category_paths c),'[]'),
        'owners',CASE WHEN blind THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('id',u.id,'name',u.name) ORDER BY u.name,u.id)
          FROM sys_user u WHERE u.deleted_at IS NULL AND EXISTS(SELECT FROM visible v WHERE v.owner_id=u.id)),'[]') END,
        'shelves',coalesce((SELECT jsonb_agg(jsonb_build_object('id',h.id,'name',h.name) ORDER BY h.name,h.id)
          FROM biz_shelf h WHERE h.deleted_at IS NULL AND EXISTS(
            SELECT FROM visible v JOIN biz_sample_unit u ON u.sample_id=v.id
            WHERE u.status='stored' AND u.deleted_at IS NULL AND u.shelf_id=h.id)),'[]'))
    );
  END IF;

  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR input-ARRAY['query','preview']<>'{}'
    OR jsonb_typeof(input->'preview') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(filters) IS DISTINCT FROM 'object'
    OR filters-ARRAY['scope','sampleId','categoryId','statuses','ownerIds','shelfIds','from','until','mode','field','search']<>'{}'
    OR EXISTS(SELECT FROM jsonb_each(filters) AS f(k,v)
      WHERE (k IN ('statuses','ownerIds','shelfIds') AND jsonb_typeof(v)<>'array')
        OR (k NOT IN ('statuses','ownerIds','shelfIds') AND jsonb_typeof(v)<>'string'))
    OR scope IS NULL OR scope NOT IN ('single','filtered','all') OR (scope='single')<>(sample_id IS NOT NULL)
    OR mode NOT IN ('pattern','text') OR field NOT IN ('name','code','supplier') OR length(needle)>128
    OR (mode='pattern' AND needle='')
    OR length(sample_id)>160 OR length(category_filter)>512
    OR coalesce(filters->>'from','') !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$'
    OR coalesce(filters->>'until','') !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$'
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;

  IF EXISTS(SELECT FROM jsonb_each(filters) AS f(k,v) CROSS JOIN LATERAL
      jsonb_array_elements(CASE WHEN jsonb_typeof(v)='array' THEN v ELSE '[]' END) AS e(value)
      WHERE jsonb_typeof(value)<>'string' OR length(value#>>'{}') NOT BETWEEN 1 AND 160)
    OR jsonb_array_length(filters->'statuses')>100 OR jsonb_array_length(filters->'ownerIds')>100 OR jsonb_array_length(filters->'shelfIds')>100
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  statuses:=ARRAY(SELECT DISTINCT jsonb_array_elements_text(filters->'statuses') ORDER BY 1);
  owners:=ARRAY(SELECT DISTINCT jsonb_array_elements_text(filters->'ownerIds') ORDER BY 1);
  shelves:=ARRAY(SELECT DISTINCT jsonb_array_elements_text(filters->'shelfIds') ORDER BY 1);
  start_date:=nullif(filters->>'from','')::date;
  end_date:=nullif(filters->>'until','')::date;

  IF blind AND (cardinality(owners)>0 OR (mode='pattern' AND field='supplier')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF EXISTS(SELECT FROM unnest(statuses) status WHERE status NOT IN ('pending','transit','stored','onsite'))
    OR start_date>end_date
    OR (scope='filtered')<>(category_filter IS NOT NULL OR cardinality(statuses)>0 OR cardinality(owners)>0
      OR cardinality(shelves)>0 OR start_date IS NOT NULL OR end_date IS NOT NULL OR needle<>'')
    OR (category_filter IS NOT NULL AND NOT EXISTS(SELECT FROM biz_category c WHERE c.id=category_filter AND c.deleted_at IS NULL))
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF mode='pattern' THEN PERFORM '' ~* needle; END IF;

  WITH RECURSIVE descendants AS (
    SELECT c.id FROM biz_category c WHERE c.id=category_filter AND c.deleted_at IS NULL
    UNION
    SELECT c.id FROM biz_category c JOIN descendants p ON p.id=c.parent_id WHERE c.deleted_at IS NULL
  ), matched AS MATERIALIZED (
    SELECT s.id,s.created_at FROM biz_sample s LEFT JOIN biz_supplier supplier ON supplier.id=s.supplier_id
    WHERE s.deleted_at IS NULL AND s.archived_at IS NULL AND stage_sample_visible(uid,s,'sample:export:xlsx')
      AND (sample_id IS NULL OR s.id=sample_id)
      AND (category_filter IS NULL OR s.category_id IN (SELECT id FROM descendants))
      AND (cardinality(statuses)=0 OR
        (CASE WHEN s.delivery_mode='onsite' AND s.status NOT IN ('stored','sealed') THEN 'onsite' ELSE s.status END)=ANY(statuses))
      AND (cardinality(owners)=0 OR s.owner_id=ANY(owners))
      AND (cardinality(shelves)=0 OR EXISTS(SELECT FROM biz_sample_unit u JOIN biz_shelf h ON h.id=u.shelf_id AND h.deleted_at IS NULL
        WHERE u.sample_id=s.id AND u.deleted_at IS NULL AND u.status='stored' AND u.shelf_id=ANY(shelves)))
      AND (start_date IS NULL OR (s.created_at AT TIME ZONE 'Asia/Shanghai')::date>=start_date)
      AND (end_date IS NULL OR (s.created_at AT TIME ZONE 'Asia/Shanghai')::date<=end_date)
      AND CASE WHEN mode='pattern' THEN
        (CASE field WHEN 'name' THEN s.name WHEN 'code' THEN coalesce(s.product_code,s.code)
          ELSE coalesce(supplier.name,s.supplier,'') END) ~* needle
        ELSE needle='' OR strpos(lower(s.name),lower(needle))>0 OR strpos(lower(coalesce(s.product_code,s.code)),lower(needle))>0
          OR (NOT blind AND (strpos(lower(coalesce(s.brand,'')),lower(needle))>0
            OR strpos(lower(coalesce(supplier.name,s.supplier,'')),lower(needle))>0))
        END
  )
  SELECT (SELECT count(*) FROM matched),coalesce(jsonb_agg(id ORDER BY created_at DESC,id),'[]') INTO match_total,match_ids
    FROM (SELECT * FROM matched ORDER BY created_at DESC,id LIMIT cap) first_matches;

  SELECT coalesce(jsonb_agg(
    CASE WHEN row->>'deliveryMode'='onsite' AND row->>'status' NOT IN ('stored','sealed')
      THEN row || '{"status":"onsite"}'::jsonb ELSE row END ORDER BY order_index),'[]') INTO projected
    FROM jsonb_array_elements(stage_excel_ledger_v1(uid,jsonb_build_object('sampleIds',match_ids,'limit',cap))->'rows')
      WITH ORDINALITY AS r(row,order_index);
  revision:=encode(sha256(convert_to(jsonb_build_array(uid,blind,filters,match_total,projected)::text,'UTF8')),'hex');
  IF (input->>'preview')::boolean THEN
    SELECT coalesce(jsonb_agg(row ORDER BY order_index),'[]') INTO selected
      FROM jsonb_array_elements(projected) WITH ORDINALITY AS r(row,order_index) WHERE order_index<=10;
  ELSE
    selected:=projected;
  END IF;
  RETURN jsonb_build_object('total',match_total,'revision',revision,'rows',selected,'limit',cap);
EXCEPTION WHEN invalid_regular_expression OR invalid_datetime_format OR datetime_field_overflow THEN
  RAISE EXCEPTION 'INVALID_ARGUMENT';
END
$ledger$;
REVOKE ALL ON FUNCTION senche.stage_mini_ledger_v1(text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.senche_native_material_v1(workspace text, app_id text, identity_hash text, operation text, input jsonb, request_key text, fingerprint text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $material$
DECLARE principal jsonb; native_user text; photo_sample_id text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(78401103);
  principal:=senche.native_principal_v1(workspace,app_id,identity_hash,NULL);
  native_user:=principal#>>'{user,id}';
  IF operation IN ('excel.ledger','excel.ledgerOptions','excel.miniLedger')
    AND NOT EXISTS(SELECT FROM jsonb_array_elements(principal->'access') AS a WHERE a->>'id'='sample:export:xlsx')
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF operation IN ('excel.ledgerOptions','excel.miniLedger') THEN
    IF request_key IS NOT NULL OR fingerprint IS NOT NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    PERFORM set_config('senche.client_scope','miniprogram',true);
    RETURN senche.stage_mini_ledger_v1(native_user,operation,input);
  END IF;
  IF operation IN ('excel.templateContext','excel.previewImport','uploads.photoContext','uploads.allocate','uploads.complete') THEN
    IF input->>'expectedActor' IS DISTINCT FROM native_user THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
    input:=input-'expectedActor';
  END IF;

  IF operation IN ('uploads.photoContext','uploads.allocate','uploads.complete') THEN
    PERFORM set_config('senche.client_scope','miniprogram',true);
    photo_sample_id:=input->>'sample_id';
    IF operation='uploads.complete' THEN
      SELECT u.sample_id INTO photo_sample_id FROM biz_material_upload u
        WHERE u.actor_id=native_user AND u.staging_key=input->>'object_key';
      IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    END IF;
    IF photo_sample_id IS NULL THEN
      IF NOT EXISTS(SELECT FROM stage_sample_grants(native_user,'sample:record:create'))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    ELSIF NOT EXISTS(SELECT FROM biz_sample s WHERE s.id=photo_sample_id
      AND stage_sample_visible(native_user,s,'sample:record:update'))
      THEN RAISE EXCEPTION 'FORBIDDEN';
    END IF;
    IF operation='uploads.photoContext' THEN RETURN jsonb_build_object('allowed',true); END IF;
  END IF;

  RETURN senche.stage_material_v1(workspace,native_user,'miniprogram',operation,input,request_key,fingerprint);
END
$material$;
REVOKE ALL ON FUNCTION public.senche_native_material_v1(text,text,text,text,jsonb,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_native_material_v1(text,text,text,text,jsonb,text,text) TO service_role;
