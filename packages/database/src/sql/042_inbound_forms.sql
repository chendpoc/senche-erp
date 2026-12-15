-- Versioned by the existing category revision. No additional fields required until configured.
ALTER TABLE biz_category ADD COLUMN inbound_forms jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK(jsonb_typeof(inbound_forms)='array');

-- Keep form data outside the receipt row: batch reads serialize the entire receipt.
CREATE TABLE biz_inbound_snapshot (
  receipt_id text PRIMARY KEY REFERENCES biz_receipt_batch(id),
  sample_id text NOT NULL REFERENCES biz_sample(id),
  confirmed_by text NOT NULL REFERENCES sys_user(id),
  confirmed_at timestamptz NOT NULL,
  quantity integer NOT NULL CHECK(quantity>0),
  shelf_id text NOT NULL REFERENCES biz_shelf(id),
  form_data jsonb NOT NULL
);
REVOKE ALL ON biz_inbound_snapshot FROM PUBLIC;

CREATE FUNCTION stage_inbound_missing(s biz_sample,c biz_category) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE missing text[]:='{}'; fields jsonb:=stage_sample_material(s.extra_data,false);
BEGIN
  IF c.id IS NULL THEN RETURN ARRAY['样品分类']; END IF;
  IF nullif(btrim(c.code_prefix),'') IS NULL THEN missing:=array_append(missing,'品类编码前缀'); END IF;
  IF (c.inbound_forms?'supplier' OR s.supplier_id IS NOT NULL)
    AND NOT EXISTS(SELECT FROM biz_supplier WHERE id=s.supplier_id AND deleted_at IS NULL AND risk_status<>'blacklisted')
    THEN missing:=array_append(missing,'有效供应商'); END IF;
  IF c.inbound_forms?'spec' AND nullif(btrim(fields->>'parameters'),'') IS NULL
    THEN missing:=array_append(missing,'产品规格参数'); END IF;
  IF c.inbound_forms?'price' AND (jsonb_typeof(fields->'referencePrice') IS DISTINCT FROM 'number'
    OR (fields->>'referencePrice')::numeric<0) THEN missing:=array_append(missing,'参考价格'); END IF;
  IF c.inbound_forms?'photo' AND NOT EXISTS(
    SELECT FROM biz_material_upload u WHERE u.status='ready' AND u.mime LIKE 'image/%'
      AND jsonb_typeof(fields->'productImages')='array' AND (fields->'productImages')?u.object_key)
    THEN missing:=array_append(missing,'产品图片'); END IF;
  IF c.inbound_forms?'credentials' AND NOT EXISTS(
    SELECT FROM biz_material_upload u WHERE u.status='ready'
      AND jsonb_typeof(fields->'qualifications')='array' AND (fields->'qualifications')?u.object_key)
    THEN missing:=array_append(missing,'资质附件'); END IF;
  RETURN missing;
END $$;
REVOKE ALL ON FUNCTION stage_inbound_missing(biz_sample,biz_category) FROM PUBLIC;

-- Preserve existing master validation, audit and row-version locking from 033.
CREATE OR REPLACE FUNCTION stage_master_v1(uid text,operation text,input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $master$
DECLARE
  entity text;
  verb text;
  permission text;
  bound text;
  key_id text;
  expected integer;
  current_row jsonb;
  new_version integer;
  page_no integer;
  page_size integer;
  search text;
  parent text;
  bad_parent boolean;
  items jsonb;
  result jsonb;
  allowed text[];
BEGIN
  IF jsonb_typeof(input) IS DISTINCT FROM 'object'
    OR operation !~ '^master\.(categories|shelves|suppliers)\.(list|get|lookup|create|update|delete)$'
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  entity:=split_part(operation,'.',2);
  verb:=split_part(operation,'.',3);
  permission:='warehouse:'||CASE entity WHEN 'categories' THEN 'category' WHEN 'shelves' THEN 'shelf'
    ELSE 'supplier' END||':manage';
  IF verb IN ('create','update','delete') OR (entity IN ('suppliers','shelves') AND verb IN ('get','list')) THEN
    IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,permission)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  ELSIF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:list:view'))
    AND NOT EXISTS(SELECT FROM stage_sample_grants(uid,permission)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT workspace_id INTO bound FROM gateway_workspace WHERE singleton;

  IF verb='get' THEN
    IF input-ARRAY['id']<>'{}' OR coalesce(input->>'id','')='' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    key_id:=input->>'id';
    IF entity='categories' THEN
      SELECT jsonb_build_object('id',c.id,'parentId',c.parent_id,'name',c.name,'codePrefix',c.code_prefix,
        'inboundForms',c.inbound_forms,'isFood',c.is_food,'version',c.version,'createdAt',c.created_at,'updatedAt',c.updated_at)
        INTO result FROM biz_category c WHERE c.id=key_id AND c.deleted_at IS NULL;
    ELSIF entity='shelves' THEN
      SELECT jsonb_build_object('id',s.id,'code',s.code,'name',s.name,'area',s.area,'warehouseId',s.warehouse_id,
        'enabled',s.enabled,'stockCount',(SELECT count(*)::integer FROM biz_sample_unit u
          WHERE u.shelf_id=s.id AND u.deleted_at IS NULL AND u.status='stored'),
        'version',s.version,'createdAt',s.created_at,'updatedAt',s.updated_at)
        INTO result FROM biz_shelf s WHERE s.id=key_id AND s.deleted_at IS NULL;
    ELSE
      SELECT jsonb_build_object('id',p.id,'name',p.name,'creditCode',p.credit_code,'factoryAddress',p.factory_address,
        'contactName',p.contact_name,'qualifications',p.qualifications,
        'riskStatus',p.risk_status,'version',p.version,'createdAt',p.created_at,'updatedAt',p.updated_at)
        INTO result FROM biz_supplier p WHERE p.id=key_id AND p.deleted_at IS NULL;
    END IF;
    IF result IS NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    RETURN result;
  END IF;

  IF verb='lookup' THEN
    IF entity='categories' THEN
      IF input<>'{}' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'parentId',c.parent_id,'name',c.name,
        'codePrefix',c.code_prefix,'inboundForms',c.inbound_forms,'isFood',c.is_food) ORDER BY c.sort_order,c.id),'[]')
        INTO items FROM biz_category c WHERE c.deleted_at IS NULL;
    ELSIF entity='shelves' THEN
      IF input-ARRAY['warehouseId']<>'{}' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'code',s.code,'name',s.name,'area',s.area,
        'warehouseId',s.warehouse_id) ORDER BY s.sort_order,s.id),'[]')
        INTO items FROM biz_shelf s WHERE s.deleted_at IS NULL AND s.enabled
          AND (input->>'warehouseId' IS NULL OR s.warehouse_id=input->>'warehouseId');
    ELSE
      IF input<>'{}' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'riskStatus',p.risk_status)
        ORDER BY p.sort_order,p.id),'[]')
        INTO items FROM biz_supplier p WHERE p.deleted_at IS NULL AND p.risk_status<>'blacklisted';
    END IF;
    RETURN jsonb_build_object('rows',items);
  END IF;

  IF verb='list' THEN
    page_no:=coalesce((input->>'page')::integer,1);
    page_size:=coalesce((input->>'pageSize')::integer,50);
    IF page_no NOT BETWEEN 1 AND 100000 OR page_size NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    search:=nullif(btrim(coalesce(input->>'search','')),'');
    IF entity='categories' THEN
      IF input-ARRAY['page','pageSize','parentId','search']<>'{}'
        OR (input?'parentId' AND input->>'parentId' IS NOT NULL AND jsonb_typeof(input->'parentId') IS DISTINCT FROM 'string')
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      WITH found AS (
        SELECT c.* FROM biz_category c WHERE c.deleted_at IS NULL
          AND (NOT (input?'parentId') OR c.parent_id IS NOT DISTINCT FROM input->>'parentId')
          AND (search IS NULL OR position(lower(search) in lower(c.name))>0)
          ORDER BY c.sort_order,c.id LIMIT page_size+1 OFFSET (page_no-1)*page_size
      ), numbered AS (SELECT found.*,row_number() OVER (ORDER BY sort_order,id) n FROM found)
      SELECT jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('id',id,'parentId',parent_id,
          'name',name,'codePrefix',code_prefix,'inboundForms',inbound_forms,'isFood',is_food,'version',version,'createdAt',created_at,
          'updatedAt',updated_at) ORDER BY n) FILTER (WHERE n<=page_size),'[]'),
        'page',page_no,'pageSize',page_size,'hasMore',count(*)>page_size) INTO result FROM numbered;
      RETURN result;
    END IF;
    IF entity='shelves' THEN
      IF input-ARRAY['page','pageSize','warehouseId','area','enabled','search']<>'{}'
        OR (input?'enabled' AND jsonb_typeof(input->'enabled') IS DISTINCT FROM 'boolean')
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      WITH found AS (
        SELECT s.*,(SELECT count(*)::integer FROM biz_sample_unit u
          WHERE u.shelf_id=s.id AND u.deleted_at IS NULL AND u.status='stored') stock
          FROM biz_shelf s WHERE s.deleted_at IS NULL
          AND (input->>'warehouseId' IS NULL OR s.warehouse_id=input->>'warehouseId')
          AND (input->>'area' IS NULL OR s.area=input->>'area')
          AND (NOT (input?'enabled') OR s.enabled=(input->>'enabled')::boolean)
          AND (search IS NULL OR position(lower(search) in lower(s.code))>0
            OR position(lower(search) in lower(s.name))>0)
          ORDER BY s.sort_order,s.id LIMIT page_size+1 OFFSET (page_no-1)*page_size
      ), numbered AS (SELECT found.*,row_number() OVER (ORDER BY sort_order,id) n FROM found)
      SELECT jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name,
          'area',area,'warehouseId',warehouse_id,'enabled',enabled,'stockCount',stock,'version',version,
          'createdAt',created_at,'updatedAt',updated_at) ORDER BY n) FILTER (WHERE n<=page_size),'[]'),
        'page',page_no,'pageSize',page_size,'hasMore',count(*)>page_size) INTO result FROM numbered;
      RETURN result;
    END IF;
    IF input-ARRAY['page','pageSize','riskStatus','search']<>'{}'
      OR (input?'riskStatus' AND (jsonb_typeof(input->'riskStatus') IS DISTINCT FROM 'string'
        OR input->>'riskStatus' NOT IN ('normal','risky','blacklisted')))
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    WITH found AS (
      SELECT p.* FROM biz_supplier p WHERE p.deleted_at IS NULL
        AND (input->>'riskStatus' IS NULL OR p.risk_status=input->>'riskStatus')
        AND (search IS NULL OR position(lower(search) in lower(p.name))>0
          OR position(lower(search) in lower(coalesce(p.credit_code,'')))>0)
        ORDER BY p.sort_order,p.id LIMIT page_size+1 OFFSET (page_no-1)*page_size
    ), numbered AS (SELECT found.*,row_number() OVER (ORDER BY sort_order,id) n FROM found)
    SELECT jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,
        'creditCode',credit_code,'factoryAddress',factory_address,'contactName',contact_name,
        'qualifications',qualifications,'riskStatus',risk_status,
        'version',version,'createdAt',created_at,'updatedAt',updated_at) ORDER BY n) FILTER (WHERE n<=page_size),'[]'),
      'page',page_no,'pageSize',page_size,'hasMore',count(*)>page_size) INTO result FROM numbered;
    RETURN result;
  END IF;

  -- Write validation: strict key allowlist, identifier and version shapes.
  allowed:=CASE verb WHEN 'delete' THEN ARRAY['id','version'] ELSE
    (CASE entity WHEN 'categories' THEN ARRAY['id','name','parentId','codePrefix','isFood','inboundForms']
      WHEN 'shelves' THEN ARRAY['id','code','name','area','warehouseId','enabled']
      ELSE ARRAY['id','name','creditCode','factoryAddress','contactName','qualifications','riskStatus'] END)
    || CASE WHEN verb='update' THEN ARRAY['version'] ELSE ARRAY[]::text[] END END;
  IF input-allowed<>'{}' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  key_id:=CASE WHEN verb='create' THEN coalesce(input->>'id',gen_random_uuid()::text) ELSE input->>'id' END;
  IF coalesce(key_id,'') !~ '^[a-zA-Z0-9_.:/-]{1,128}$' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF verb='create' THEN
    IF NOT (input ?& CASE entity WHEN 'shelves' THEN ARRAY['code','name'] ELSE ARRAY['name'] END)
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  ELSE
    IF coalesce(input->>'version','') !~ '^[1-9][0-9]{0,8}$' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    expected:=(input->>'version')::integer;
    IF verb='update' AND input-ARRAY['id','version']='{}' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  END IF;
  IF input?'name' AND (jsonb_typeof(input->'name') IS DISTINCT FROM 'string'
    OR length(btrim(input->>'name')) NOT BETWEEN 1 AND 80) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;

  IF entity='categories' THEN
    IF input?'inboundForms' THEN
      IF jsonb_typeof(input->'inboundForms') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF jsonb_array_length(input->'inboundForms')>5 OR
         NOT (input->'inboundForms' <@ '["supplier","spec","photo","price","credentials"]'::jsonb) OR
         (SELECT count(DISTINCT item) FROM jsonb_array_elements_text(input->'inboundForms') item)
           <>jsonb_array_length(input->'inboundForms') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    END IF;
    IF input?'codePrefix' AND (jsonb_typeof(input->'codePrefix') IS DISTINCT FROM 'string'
      OR input->>'codePrefix' !~ '^[A-Z0-9]{1,16}$') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF input?'isFood' AND jsonb_typeof(input->'isFood') IS DISTINCT FROM 'boolean'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF input?'parentId' AND input->>'parentId' IS NOT NULL AND jsonb_typeof(input->'parentId') IS DISTINCT FROM 'string'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    -- Serialize tree mutations: a concurrent move cannot slip a cycle past the
    -- ancestor check because every reparent holds this lock from check to commit.
    PERFORM pg_advisory_xact_lock(hashtextextended('stage-master/category-tree',0));
  ELSIF entity='shelves' THEN
    IF input?'code' AND (jsonb_typeof(input->'code') IS DISTINCT FROM 'string'
      OR input->>'code' !~ '^[A-Za-z0-9_.:-]{1,64}$') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF input?'area' AND input->>'area' IS NOT NULL AND (jsonb_typeof(input->'area') IS DISTINCT FROM 'string'
      OR length(input->>'area')>80) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF input?'enabled' AND jsonb_typeof(input->'enabled') IS DISTINCT FROM 'boolean'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF input?'warehouseId' AND input->>'warehouseId' IS NOT NULL
      AND (jsonb_typeof(input->'warehouseId') IS DISTINCT FROM 'string' OR input->>'warehouseId' IS DISTINCT FROM bound)
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  ELSE
    IF input?'creditCode' AND input->>'creditCode' IS NOT NULL AND (jsonb_typeof(input->'creditCode') IS DISTINCT FROM 'string'
      OR input->>'creditCode' !~ '^[0-9A-Z]{18}$') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF input?'factoryAddress' AND input->>'factoryAddress' IS NOT NULL
      AND (jsonb_typeof(input->'factoryAddress') IS DISTINCT FROM 'string' OR length(input->>'factoryAddress')>200)
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF input?'contactName' AND input->>'contactName' IS NOT NULL
      AND (jsonb_typeof(input->'contactName') IS DISTINCT FROM 'string' OR length(input->>'contactName')>80)
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF input?'riskStatus' AND (jsonb_typeof(input->'riskStatus') IS DISTINCT FROM 'string'
      OR input->>'riskStatus' NOT IN ('normal','risky','blacklisted')) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF input?'qualifications' AND (jsonb_typeof(input->'qualifications') IS DISTINCT FROM 'array'
      OR jsonb_array_length(input->'qualifications')>20 OR EXISTS(SELECT FROM jsonb_array_elements(input->'qualifications') q
        WHERE jsonb_typeof(q) IS DISTINCT FROM 'string' OR NOT EXISTS(SELECT FROM biz_material_upload up
          WHERE up.actor_id=uid AND up.object_key=(q#>>'{}') AND up.status='ready')))
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  END IF;

  -- Lock the target row and pin its optimistic-lock version. For shelves this
  -- FOR UPDATE conflicts with the FOR SHARE that inbound confirmation takes, so
  -- disabling or deleting a shelf can never race a concurrent shelf assignment.
  IF verb<>'create' THEN
    IF entity='categories' THEN
      SELECT to_jsonb(c) INTO current_row FROM biz_category c
        WHERE c.id=key_id AND c.version=expected AND c.deleted_at IS NULL FOR UPDATE;
    ELSIF entity='shelves' THEN
      SELECT to_jsonb(s) INTO current_row FROM biz_shelf s
        WHERE s.id=key_id AND s.version=expected AND s.deleted_at IS NULL FOR UPDATE;
    ELSE
      SELECT to_jsonb(p) INTO current_row FROM biz_supplier p
        WHERE p.id=key_id AND p.version=expected AND p.deleted_at IS NULL FOR UPDATE;
    END IF;
    IF current_row IS NULL THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  END IF;

  IF entity='categories' THEN
    parent:=input->>'parentId';
    IF (verb='create' OR input?'parentId') AND parent IS NOT NULL THEN
      IF parent=key_id OR NOT EXISTS(SELECT FROM biz_category WHERE id=parent AND deleted_at IS NULL)
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      -- A cycle forms exactly when the moving node is an ancestor of its new parent.
      WITH RECURSIVE lineage(id,parent_id) AS (
        SELECT c.id,c.parent_id FROM biz_category c WHERE c.id=parent
        UNION
        SELECT c.id,c.parent_id FROM biz_category c JOIN lineage l ON c.id=l.parent_id
      )
      SELECT EXISTS(SELECT FROM lineage WHERE id=key_id) INTO bad_parent;
      IF bad_parent THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    END IF;
    IF verb='delete' THEN
      IF EXISTS(SELECT FROM biz_category WHERE parent_id=key_id AND deleted_at IS NULL)
        OR EXISTS(SELECT FROM biz_sample WHERE category_id=key_id AND deleted_at IS NULL)
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      UPDATE biz_category SET deleted_at=now(),updated_at=now(),version=version+1
        WHERE id=key_id RETURNING version INTO new_version;
    ELSIF verb='create' THEN
      INSERT INTO biz_category(id,parent_id,name,code_prefix,is_food,inbound_forms)
        VALUES(key_id,parent,btrim(input->>'name'),input->>'codePrefix',coalesce((input->>'isFood')::boolean,false),
          coalesce(input->'inboundForms','[]'::jsonb))
        RETURNING version INTO new_version;
    ELSE
      UPDATE biz_category SET
        name=CASE WHEN input?'name' THEN btrim(input->>'name') ELSE name END,
        parent_id=CASE WHEN input?'parentId' THEN parent ELSE parent_id END,
        code_prefix=CASE WHEN input?'codePrefix' THEN input->>'codePrefix' ELSE code_prefix END,
        inbound_forms=coalesce(input->'inboundForms',inbound_forms),
        is_food=CASE WHEN input?'isFood' THEN (input->>'isFood')::boolean ELSE is_food END,
        version=version+1,updated_at=now() WHERE id=key_id RETURNING version INTO new_version;
    END IF;
  ELSIF entity='shelves' THEN
    IF verb='create' THEN
      INSERT INTO biz_shelf(id,code,name,area,warehouse_id,enabled)
        VALUES(key_id,input->>'code',btrim(input->>'name'),input->>'area',coalesce(input->>'warehouseId',bound),
          coalesce((input->>'enabled')::boolean,true)) RETURNING version INTO new_version;
    ELSE
      -- A shelf holding in-stock units can be neither disabled nor deleted.
      IF (verb='delete' OR (input?'enabled' AND NOT (input->>'enabled')::boolean AND (current_row->>'enabled')::boolean))
        AND EXISTS(SELECT FROM biz_sample_unit u WHERE u.shelf_id=key_id AND u.deleted_at IS NULL AND u.status='stored')
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF verb='delete' THEN
        UPDATE biz_shelf SET deleted_at=now(),updated_at=now(),version=version+1
          WHERE id=key_id RETURNING version INTO new_version;
      ELSE
        UPDATE biz_shelf SET
          code=CASE WHEN input?'code' THEN input->>'code' ELSE code END,
          name=CASE WHEN input?'name' THEN btrim(input->>'name') ELSE name END,
          area=CASE WHEN input?'area' THEN input->>'area' ELSE area END,
          warehouse_id=CASE WHEN input?'warehouseId' THEN input->>'warehouseId' ELSE warehouse_id END,
          enabled=CASE WHEN input?'enabled' THEN (input->>'enabled')::boolean ELSE enabled END,
          version=version+1,updated_at=now() WHERE id=key_id RETURNING version INTO new_version;
      END IF;
    END IF;
  ELSE
    IF verb='delete' THEN
      UPDATE biz_supplier SET deleted_at=now(),updated_at=now(),version=version+1
        WHERE id=key_id RETURNING version INTO new_version;
    ELSIF verb='create' THEN
      INSERT INTO biz_supplier(id,name,credit_code,factory_address,contact_name,qualifications,risk_status)
        VALUES(key_id,btrim(input->>'name'),input->>'creditCode',input->>'factoryAddress',input->>'contactName',
          coalesce(input->'qualifications','[]'::jsonb),coalesce(input->>'riskStatus','normal'))
        RETURNING version INTO new_version;
    ELSE
      UPDATE biz_supplier SET
        name=CASE WHEN input?'name' THEN btrim(input->>'name') ELSE name END,
        credit_code=CASE WHEN input?'creditCode' THEN input->>'creditCode' ELSE credit_code END,
        factory_address=CASE WHEN input?'factoryAddress' THEN input->>'factoryAddress' ELSE factory_address END,
        contact_name=CASE WHEN input?'contactName' THEN input->>'contactName' ELSE contact_name END,
        qualifications=CASE WHEN input?'qualifications' THEN input->'qualifications' ELSE qualifications END,
        risk_status=CASE WHEN input?'riskStatus' THEN input->>'riskStatus' ELSE risk_status END,
        version=version+1,updated_at=now() WHERE id=key_id RETURNING version INTO new_version;
    END IF;
  END IF;
  RETURN jsonb_build_object('id',key_id,'version',new_version);
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'ALREADY_EXISTS';
  WHEN foreign_key_violation OR check_violation OR not_null_violation OR invalid_text_representation
    OR numeric_value_out_of_range OR datetime_field_overflow OR invalid_datetime_format
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END
$master$;

-- Readiness is advisory. Revalidate under the same locks that mint units.
CREATE OR REPLACE FUNCTION stage_inbound_legacy_v1(uid text,operation text,input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  b biz_receipt_batch%ROWTYPE;
  s biz_sample%ROWTYPE;
  category biz_category%ROWTYPE;
  shelf biz_shelf%ROWTYPE;
  sid text:=input->>'sampleId';
  tracking text:=nullif(btrim(input->>'trackingNumber'),'');
  scan text:=input->>'code';
  expected integer;
  candidates text[];
  permission text;
  allowed text[];
  result jsonb;
  cap integer;
  sample_token text;
BEGIN
  CASE operation
    WHEN 'inbound.receipts' THEN permission:='inbound:receive'; allowed:=ARRAY['sampleId','code','trackingNumber','quantity','state','note','evidenceFiles'];
    WHEN 'inbound.claim' THEN permission:='inbound:claim'; allowed:=ARRAY['receiptBatchId','sampleId','version'];
    WHEN 'inbound.confirm' THEN permission:='inbound:confirm'; allowed:=ARRAY['receiptBatchId','shelfId','manufacturedOn','expiresOn','version'];
    WHEN 'inbound.unclaimed' THEN permission:='inbound:claim'; allowed:=ARRAY['after','limit','trackingNumber'];
    WHEN 'inbound.batches' THEN permission:='sample:list:view'; allowed:=ARRAY['sampleId','after','limit'];
    ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
  END CASE;
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR input-allowed<>'{}'
    OR EXISTS(SELECT FROM jsonb_each(input) kv WHERE
      CASE WHEN kv.key IN ('quantity','version') THEN jsonb_typeof(kv.value)<>'number'
        WHEN kv.key='evidenceFiles' THEN jsonb_typeof(kv.value)<>'array'
        WHEN kv.key='limit' THEN (kv.value#>>'{}') !~ '^[0-9]{1,3}$'
        ELSE jsonb_typeof(kv.value)<>'string' OR length(btrim(kv.value#>>'{}')) NOT BETWEEN 1 AND 500 END)
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,permission)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;

  IF operation IN ('inbound.batches','inbound.unclaimed') THEN
    cap:=coalesce((input->>'limit')::int,50);
    IF cap NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF operation='inbound.batches' AND NOT EXISTS(
      SELECT FROM biz_sample x WHERE x.id=sid AND stage_sample_visible(uid,x,permission))
      THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    SELECT coalesce(jsonb_agg(CASE WHEN stage_sample_blind(uid) THEN to_jsonb(v)-ARRAY['received_by','confirmed_by','note','evidence_files','tracking_number'] ELSE to_jsonb(v) END ORDER BY v.id),'[]') INTO result FROM (
      SELECT batch.* FROM biz_receipt_batch batch WHERE batch.id>coalesce(input->>'after','') AND (
        (operation='inbound.batches' AND batch.sample_id=sid) OR
        (operation='inbound.unclaimed' AND batch.sample_id IS NULL AND (tracking IS NULL OR batch.tracking_number=tracking)
         AND (batch.received_by=uid OR EXISTS(SELECT FROM stage_sample_grants(uid,'inbound:receive') WHERE data_scope='ALL')
           OR EXISTS(SELECT FROM biz_sample x WHERE x.archived_at IS NULL AND x.tracking_number=batch.tracking_number AND stage_sample_visible(uid,x,permission)))))
      ORDER BY batch.id LIMIT cap) v;
    IF operation='inbound.batches' AND NOT stage_sample_blind(uid) THEN
      SELECT * INTO s FROM biz_sample WHERE id=sid;
      IF stage_sample_visible(uid,s,'inbound:confirm') OR stage_sample_visible(uid,s,'sample:record:update') THEN
        SELECT * INTO category FROM biz_category WHERE id=s.category_id AND deleted_at IS NULL;
        RETURN jsonb_build_object('rows',result,'missingFields',stage_inbound_missing(s,category));
      END IF;
    END IF;
    RETURN jsonb_build_object('rows',result);
  END IF;

  IF operation='inbound.receipts' THEN
    IF input ? 'evidenceFiles' AND (jsonb_array_length(input->'evidenceFiles')>12 OR EXISTS(
      SELECT FROM jsonb_array_elements(input->'evidenceFiles') f WHERE jsonb_typeof(f)<>'string' OR
      length(f#>>'{}') NOT BETWEEN 1 AND 450)) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF EXISTS(SELECT FROM jsonb_array_elements_text(input->'evidenceFiles') f(k) WHERE NOT EXISTS (
      SELECT FROM biz_material_upload u WHERE u.actor_id=uid AND u.object_key=f.k AND u.status='ready')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF coalesce(input->>'quantity','') !~ '^[1-9][0-9]{0,4}$' OR (input->>'quantity')::int>10000
      OR coalesce(input->>'state','pending') NOT IN ('pending','quarantined','late') OR num_nonnulls(sid,scan)>1
      OR num_nonnulls(sid,scan,tracking)=0 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF sid IS NULL AND scan IS NULL THEN
      SELECT array_agg(x.id) INTO candidates FROM biz_sample x WHERE x.deleted_at IS NULL
        AND x.archived_at IS NULL AND x.tracking_number=tracking AND stage_sample_visible(uid,x,permission);
      IF cardinality(candidates)>1 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      sid:=candidates[1];
    END IF;
    IF sid IS NOT NULL OR scan IS NOT NULL THEN
      SELECT x.* INTO s FROM biz_sample x WHERE (x.id=sid OR x.code=scan OR x.qr_code=scan OR x.product_code=scan OR EXISTS(
        SELECT FROM gateway_warehouse_fragment f WHERE f.path='["root","sampleQrTokens"]' AND f.entry='/'||x.id
          AND 'SENCHE:SQ1:'||(f.body#>>'{}')=scan)) AND x.archived_at IS NULL
        AND stage_sample_visible(uid,x,permission) FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF tracking IS NOT NULL AND s.tracking_number IS NOT NULL AND tracking<>s.tracking_number THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    END IF;
    INSERT INTO biz_receipt_batch(id,sample_id,tracking_number,quantity,state,note,evidence_files,received_by)
      VALUES(gen_random_uuid()::text,s.id,coalesce(tracking,s.tracking_number),(input->>'quantity')::int,
        CASE WHEN s.extra_data?'shortClose' AND coalesce(input->>'state','pending')='pending' THEN 'late'
          ELSE coalesce(input->>'state','pending') END,coalesce(input->>'note',''),coalesce(input->'evidenceFiles','[]'),uid) RETURNING * INTO b;
  ELSE
    IF coalesce(input->>'version','') !~ '^[1-9][0-9]{0,8}$' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    expected:=(input->>'version')::int;
    SELECT * INTO b FROM biz_receipt_batch WHERE id=input->>'receiptBatchId' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    SELECT x.* INTO s FROM biz_sample x WHERE x.id=CASE WHEN operation='inbound.claim' THEN sid ELSE b.sample_id END
      AND x.archived_at IS NULL AND stage_sample_visible(uid,x,permission) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF b.version<>expected THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
    IF operation='inbound.claim' THEN
      IF b.sample_id IS NOT NULL THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      IF b.tracking_number IS DISTINCT FROM s.tracking_number AND NOT EXISTS(
        SELECT FROM stage_sample_grants(uid,'inbound:receive') WHERE data_scope='ALL')
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      UPDATE biz_receipt_batch SET sample_id=s.id,version=version+1,
        state=CASE WHEN s.extra_data?'shortClose' AND b.state='pending' THEN 'late' ELSE b.state END WHERE id=b.id RETURNING * INTO b;
    ELSE
      IF b.state NOT IN ('pending','late') THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      SELECT * INTO category FROM biz_category WHERE id=s.category_id AND deleted_at IS NULL FOR SHARE;
      IF NOT FOUND OR nullif(btrim(category.code_prefix),'') IS NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF s.supplier_id IS NOT NULL THEN
        PERFORM FROM biz_supplier WHERE id=s.supplier_id AND deleted_at IS NULL AND risk_status<>'blacklisted' FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      END IF;
      IF cardinality(stage_inbound_missing(s,category))>0 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      SELECT * INTO shelf FROM biz_shelf WHERE id=input->>'shelfId' AND enabled AND deleted_at IS NULL
        AND warehouse_id=(SELECT workspace_id FROM gateway_workspace WHERE singleton) FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      IF (input ? 'manufacturedOn')<>(input ? 'expiresOn') OR (input->>'manufacturedOn') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR (input->>'expiresOn') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      b.manufactured_on:=(input->>'manufacturedOn')::date;
      b.expires_on:=(input->>'expiresOn')::date;
      IF b.expires_on<b.manufactured_on THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      UPDATE biz_receipt_batch SET state='confirmed',confirmed_by=uid,confirmed_at=clock_timestamp(),original_shelf_id=shelf.id,
        manufactured_on=b.manufactured_on,expires_on=b.expires_on,version=version+1 WHERE id=b.id RETURNING * INTO b;
      INSERT INTO biz_inbound_snapshot(receipt_id,sample_id,confirmed_by,confirmed_at,quantity,shelf_id,form_data)
      VALUES(b.id,s.id,uid,b.confirmed_at,b.quantity,shelf.id,jsonb_build_object(
        'formatVersion',1,'categoryId',category.id,'categoryName',category.name,'ruleVersion',category.version,
        'forms',category.inbound_forms,'sampleVersion',s.version,'name',s.name,'code',s.code,
        'supplierId',s.supplier_id,'supplier',s.supplier,'material',stage_sample_material(s.extra_data,false),
        'manufacturedOn',b.manufactured_on,'expiresOn',b.expires_on));
      IF s.product_code IS NULL THEN
        INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES('["root","sampleQrTokens"]','','{"kind":"map"}')
          ON CONFLICT DO NOTHING;
        INSERT INTO gateway_warehouse_fragment(path,entry,body)
          VALUES('["root","sampleQrTokens"]','/'||s.id,to_jsonb(replace(gen_random_uuid()::text,'-','')))
          ON CONFLICT(path,entry) DO UPDATE SET body=CASE WHEN gateway_warehouse_fragment.body#>>'{}' ~ '^[a-f0-9]{32}$'
            THEN gateway_warehouse_fragment.body ELSE excluded.body END RETURNING body#>>'{}' INTO sample_token;
        UPDATE biz_sample SET product_code=coalesce((SELECT code FROM wf_sample_intake_number WHERE sample_id=s.id),
          category.code_prefix||'-'||nextval('biz_unit_code_seq')::text),qr_code='SENCHE:SQ1:'||sample_token,
          version=version+1,updated_at=now() WHERE id=s.id;
      END IF;
      WITH minted AS MATERIALIZED (SELECT category.code_prefix||'-'||nextval('biz_unit_code_seq')::text AS code
        FROM generate_series(1,b.quantity))
      INSERT INTO biz_sample_unit(id,sample_id,shelf_id,status,receipt_batch_id,product_code,qr_code,service_fields)
      SELECT gen_random_uuid()::text,s.id,shelf.id,'stored',b.id,code,'senche://unit/'||code,
        jsonb_build_object('attributes',jsonb_build_object('code',code,'typeId',coalesce(s.extra_data->>'typeId',s.category_id),
          'receivedAt',b.received_at,'shelvedAt',b.confirmed_at)) FROM minted;
    END IF;
  END IF;
  IF b.sample_id IS NOT NULL AND operation IN ('inbound.receipts','inbound.claim') THEN
    INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata)
      SELECT gen_random_uuid()::text,b.sample_id,f.key,jsonb_build_object('kind','receipt','batchId',b.id)
      FROM jsonb_array_elements_text(b.evidence_files) f(key);
  END IF;
  RETURN jsonb_build_object('id',b.id,'receiptBatchId',b.id,'sampleId',b.sample_id,'state',b.state,'version',b.version,'quantity',b.quantity);
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_text_representation THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;
