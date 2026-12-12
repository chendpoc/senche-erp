-- Install the ready-asset checks after 032 adds the upload status column.

-- Historical migration files retain their released checksums.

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
        'isFood',c.is_food,'version',c.version,'createdAt',c.created_at,'updatedAt',c.updated_at)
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
        'codePrefix',c.code_prefix,'isFood',c.is_food) ORDER BY c.sort_order,c.id),'[]')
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
          'name',name,'codePrefix',code_prefix,'isFood',is_food,'version',version,'createdAt',created_at,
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
    (CASE entity WHEN 'categories' THEN ARRAY['id','name','parentId','codePrefix','isFood']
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
      INSERT INTO biz_category(id,parent_id,name,code_prefix,is_food)
        VALUES(key_id,parent,btrim(input->>'name'),input->>'codePrefix',coalesce((input->>'isFood')::boolean,false))
        RETURNING version INTO new_version;
    ELSE
      UPDATE biz_category SET
        name=CASE WHEN input?'name' THEN btrim(input->>'name') ELSE name END,
        parent_id=CASE WHEN input?'parentId' THEN parent ELSE parent_id END,
        code_prefix=CASE WHEN input?'codePrefix' THEN input->>'codePrefix' ELSE code_prefix END,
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

CREATE OR REPLACE FUNCTION stage_samples_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE perm text; sample biz_sample; src text; dest text; item jsonb; ids jsonb:='[]'; rows_found jsonb;
  factory text; page_size integer:=coalesce((input->>'pageSize')::integer,50); page_no integer:=coalesce((input->>'page')::integer,1);
BEGIN
  perm:=CASE operation WHEN 'samples.create' THEN 'sample:record:create' WHEN 'samples.supplement' THEN 'sample:record:supplement'
    WHEN 'samples.archive' THEN 'sample:record:delete' WHEN 'samples.restart' THEN 'sample:record:delete'
    WHEN 'samples.reassign' THEN 'sample:record:reassign' ELSE 'sample:list:view' END;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,perm)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF operation IN ('samples.list','samples.pool') THEN
    IF input-ARRAY['categoryId','supplierId','minPrice','maxPrice','page','pageSize']<>'{}'
      OR page_size NOT BETWEEN 1 AND 200 OR page_no NOT BETWEEN 1 AND 100000 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF stage_sample_blind(uid) AND input ?| ARRAY['supplierId','minPrice','maxPrice'] THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    SELECT coalesce(jsonb_agg(stage_sample_projection(q,uid) ORDER BY (q).created_at DESC,(q).id),'[]') INTO rows_found
      FROM (SELECT s AS q FROM biz_sample s WHERE (stage_sample_visible(uid,s,perm) OR (operation='samples.pool' AND s.deleted_at IS NOT NULL AND stage_sample_visible(uid,s,'sample:record:delete')))
        AND ((operation='samples.pool')=(s.archived_at IS NOT NULL))
        AND (input->>'categoryId' IS NULL OR s.category_id=input->>'categoryId')
        AND (input->>'supplierId' IS NULL OR s.supplier_id=input->>'supplierId')
        AND (input->>'minPrice' IS NULL OR (CASE WHEN jsonb_typeof(s.extra_data->'buyer_quoted_price')='number' THEN (s.extra_data->>'buyer_quoted_price')::numeric END) >= (input->>'minPrice')::numeric)
        AND (input->>'maxPrice' IS NULL OR (CASE WHEN jsonb_typeof(s.extra_data->'buyer_quoted_price')='number' THEN (s.extra_data->>'buyer_quoted_price')::numeric END) <= (input->>'maxPrice')::numeric)
        ORDER BY s.created_at DESC,s.id LIMIT page_size OFFSET (page_no-1)*page_size) found;
    RETURN jsonb_build_object('rows',rows_found,'page',page_no,'pageSize',page_size);
  ELSIF operation IN ('samples.detail','samples.quick') THEN
    SELECT s.* INTO sample FROM biz_sample s WHERE (stage_sample_visible(uid,s,perm) OR (s.deleted_at IS NOT NULL AND stage_sample_visible(uid,s,'sample:record:delete')))
      AND CASE WHEN operation='samples.detail' THEN s.id=input->>'id' ELSE input->>'code' IN (s.code,s.product_code,s.qr_code) END;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    RETURN stage_sample_projection(sample,uid);
  ELSIF operation='samples.create' THEN
    IF input-ARRAY['categoryId','supplierId','name','deliveryMode','trackingNumber','carrier','material']<>'{}'
      OR coalesce(length(trim(input->>'name')),0) NOT BETWEEN 1 AND 200 OR coalesce(input->>'deliveryMode','') NOT IN ('courier','onsite')
      OR jsonb_typeof(input->'material') IS DISTINCT FROM 'object' OR coalesce(input#>>'{material,quantity}','') !~ '^[1-9][0-9]{0,5}$'
      OR (input->'material')-ARRAY['productImages','parameters','quantity','referencePrice','factoryEndorsement','qualifications','capacity','notes']<>'{}'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF EXISTS(SELECT FROM jsonb_array_elements_text(coalesce(input#>'{material,productImages}','[]') ||
        coalesce(input#>'{material,qualifications}','[]')) f(key) WHERE NOT EXISTS(
          SELECT FROM biz_material_upload up WHERE up.actor_id=uid AND up.object_key=f.key AND up.status='ready'))
      THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF EXISTS(SELECT FROM jsonb_array_elements_text(input#>'{material,productImages}') f(key)
      JOIN biz_material_upload up ON up.object_key=f.key AND up.status='ready' WHERE up.mime NOT LIKE 'image/%')
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    PERFORM FROM biz_category WHERE id=input->>'categoryId' AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    SELECT name INTO factory FROM biz_supplier WHERE id=input->>'supplierId' AND deleted_at IS NULL AND risk_status<>'blacklisted' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    INSERT INTO biz_sample(id,code,name,status,warehouse_status,owner_id,category_id,supplier_id,supplier,delivery_mode,extra_data,carrier,tracking_number)
      VALUES(gen_random_uuid()::text,'S-'||gen_random_uuid(),input->>'name','pending','pending',uid,input->>'categoryId',
        input->>'supplierId',factory,input->>'deliveryMode',jsonb_build_object('submitterId',uid) || stage_sample_material(input->'material',true),
        input->>'carrier',input->>'trackingNumber') RETURNING * INTO sample;
    INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata,sort_order)
      SELECT gen_random_uuid()::text,sample.id,f.file_key,jsonb_build_object('kind','product'),f.ord
      FROM jsonb_array_elements_text(input#>'{material,productImages}') WITH ORDINALITY AS f(file_key,ord);
    IF NOT stage_sample_visible(uid,sample,perm) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  ELSIF operation='samples.reassign' THEN
    IF input-ARRAY['fromUserId','toUserId','samples']<>'{}' OR jsonb_typeof(input->'samples') IS DISTINCT FROM 'array'
      OR jsonb_array_length(input->'samples') NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    src:=input->>'fromUserId'; dest:=input->>'toUserId';
    IF src=dest OR NOT EXISTS(SELECT FROM sys_user WHERE id=src)
      OR NOT EXISTS(SELECT FROM stage_sample_grants(dest,'sample:record:create')) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF EXISTS(SELECT FROM sys_user WHERE id=src AND status='active' AND deleted_at IS NULL) AND
      (NOT EXISTS(SELECT FROM sys_mp_allowlist a WHERE src IN (a.bound_user_id,a.reserved_user_id))
       OR EXISTS(SELECT FROM sys_mp_allowlist a WHERE src IN (a.bound_user_id,a.reserved_user_id) AND a.active AND a.deleted_at IS NULL
          AND (a.expires_at IS NULL OR a.expires_at>now()))) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(input->'samples') ORDER BY value->>'id' LOOP
      SELECT s.* INTO sample FROM biz_sample s WHERE s.id=item->>'id' AND s.owner_id=src AND stage_sample_visible(uid,s,perm) FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF sample.version IS DISTINCT FROM (item->>'version')::integer THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      UPDATE biz_sample SET owner_id=dest,version=version+1,updated_at=now() WHERE id=sample.id;
      INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES(gen_random_uuid()::text,uid,operation,sample.id,
        jsonb_build_object('previousOwnerId',src,'newOwnerId',dest));
      ids:=ids || to_jsonb(sample.id);
    END LOOP;
    RETURN jsonb_build_object('ids',ids);
  ELSIF operation IN ('samples.supplement','samples.archive','samples.restart') THEN
    SELECT s.* INTO sample FROM biz_sample s WHERE s.id=input->>'id' AND stage_sample_visible(uid,s,perm) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF sample.version IS DISTINCT FROM (input->>'version')::integer THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
    IF operation='samples.supplement' THEN
      IF sample.delivery_mode<>'courier' OR sample.archived_at IS NOT NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      UPDATE biz_sample SET carrier=input->>'carrier',tracking_number=input->>'trackingNumber',version=version+1,updated_at=now()
        WHERE id=sample.id RETURNING * INTO sample;
    ELSIF operation='samples.archive' THEN
      IF sample.archived_at IS NOT NULL OR EXISTS(SELECT FROM biz_sample_unit WHERE sample_id=sample.id AND deleted_at IS NULL
          AND status IN ('stored','consumed','pendingShelf','quarantined'))
        OR EXISTS(SELECT FROM biz_receipt_batch WHERE sample_id=sample.id AND state IN ('pending','late','quarantined'))
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      UPDATE biz_sample SET archived_at=now(),version=version+1,updated_at=now() WHERE id=sample.id RETURNING * INTO sample;
    ELSE
      IF sample.archived_at IS NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      UPDATE biz_sample SET archived_at=NULL,deleted_at=NULL,extra_data=extra_data-'deleted'-'deletedBy',service_fields=service_fields-'deletedAt',version=version+1,updated_at=now() WHERE id=sample.id RETURNING * INTO sample;
    END IF;
  ELSE RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  RETURN jsonb_build_object('id',sample.id,'code',sample.code,'version',sample.version);
END $$;

CREATE OR REPLACE FUNCTION stage_sample_update_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  s biz_sample;
  changed text[];
  next_tags jsonb;
  factory text;
BEGIN
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR
    input-ARRAY['id','version','name','supplierId','categoryId','carrier','trackingNumber','shelfId','status','tags','verified',
      'quantity','referencePrice','productImages','parameters','factoryEndorsement','qualifications','capacity','notes']<>'{}' OR
    coalesce(input->>'version','') !~ '^[1-9][0-9]{0,8}$' OR
    NOT EXISTS(SELECT FROM jsonb_object_keys(input) key WHERE key NOT IN ('id','version')) OR
    (input ? 'name' AND (jsonb_typeof(input->'name')<>'string' OR length(btrim(input->>'name')) NOT BETWEEN 1 AND 200)) OR
    (input ?| ARRAY['supplierId','categoryId','carrier','trackingNumber'] AND EXISTS(
      SELECT FROM jsonb_each(input) field WHERE field.key IN ('supplierId','categoryId','carrier','trackingNumber')
        AND (jsonb_typeof(field.value)<>'string' OR length(btrim(field.value#>>'{}')) NOT BETWEEN 1 AND 200))) OR
    (input ? 'status' AND input->>'status' NOT IN ('stored','sealed')) OR
    (input ?| ARRAY['parameters','factoryEndorsement','capacity','notes'] AND EXISTS(
      SELECT FROM jsonb_each(input) field WHERE field.key IN ('parameters','factoryEndorsement','capacity','notes')
        AND (jsonb_typeof(field.value)<>'string' OR length(field.value#>>'{}')>4000))) OR
    (input ? 'quantity' AND (jsonb_typeof(input->'quantity')<>'number' OR (input->>'quantity')::numeric<>floor((input->>'quantity')::numeric)
      OR (input->>'quantity')::numeric NOT BETWEEN 1 AND 100000)) OR
    (input ? 'referencePrice' AND (jsonb_typeof(input->'referencePrice') NOT IN ('number','null')
      OR (jsonb_typeof(input->'referencePrice')='number' AND (input->>'referencePrice')::numeric NOT BETWEEN 0 AND 1000000000))) OR
    (input ? 'verified' AND input->'verified'<>'true'::jsonb) OR
    (input ?| ARRAY['productImages','qualifications'] AND EXISTS(
      SELECT FROM jsonb_each(input) field WHERE field.key IN ('productImages','qualifications')
        AND (jsonb_typeof(field.value)<>'array' OR jsonb_array_length(field.value)>20 OR EXISTS(
          SELECT FROM jsonb_array_elements(field.value) item WHERE jsonb_typeof(item)<>'string'
            OR length(item#>>'{}') NOT BETWEEN 1 AND 512)))) OR
    ((input ? 'carrier')<>(input ? 'trackingNumber')) OR
    (input ? 'tags' AND (jsonb_typeof(input->'tags')<>'array' OR jsonb_array_length(input->'tags')>20 OR EXISTS(
      SELECT FROM jsonb_array_elements(input->'tags') tag WHERE jsonb_typeof(tag)<>'string'
        OR length(btrim(tag#>>'{}')) NOT BETWEEN 1 AND 30) OR
      (SELECT count(DISTINCT value) FROM jsonb_array_elements(input->'tags'))<>jsonb_array_length(input->'tags')))
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:record:update')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT x.* INTO s FROM biz_sample x WHERE x.id=input->>'id' AND x.deleted_at IS NULL AND x.archived_at IS NULL
    AND stage_sample_visible(uid,x,'sample:record:update') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF s.version<>(input->>'version')::integer THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  IF input ?| ARRAY['shelfId','status'] AND NOT EXISTS(
    SELECT FROM stage_sample_grants(uid,'sample:location:update')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF input ? 'shelfId' AND NOT EXISTS(SELECT FROM biz_shelf WHERE id=input->>'shelfId' AND enabled AND deleted_at IS NULL
    AND warehouse_id=(SELECT workspace_id FROM gateway_workspace WHERE singleton)) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF (input->>'status'='stored' OR input ? 'verified') AND NOT EXISTS(
    SELECT FROM biz_receipt_batch WHERE sample_id=s.id AND state='confirmed') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF input ? 'verified' AND NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:verify')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF input ? 'carrier' AND s.delivery_mode<>'courier' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF input ? 'categoryId' THEN
    PERFORM FROM biz_category WHERE id=input->>'categoryId' AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  END IF;
  IF input ? 'supplierId' THEN
    SELECT name INTO factory FROM biz_supplier WHERE id=input->>'supplierId' AND deleted_at IS NULL AND risk_status<>'blacklisted' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements_text(coalesce(input->'productImages','[]')||coalesce(input->'qualifications','[]')) f(key)
    WHERE NOT EXISTS(SELECT FROM biz_material_upload up WHERE up.actor_id=uid AND up.object_key=f.key AND up.status='ready')
      AND f.key NOT IN (SELECT jsonb_array_elements_text(coalesce(s.extra_data->'product_images','[]')||coalesce(s.extra_data->'factory_credentials','[]'))))
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements_text(input->'productImages') f(key)
    JOIN biz_material_upload up ON up.object_key=f.key AND up.status='ready' WHERE up.mime NOT LIKE 'image/%') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  next_tags:=coalesce(input->'tags',s.tags);
  IF s.verified_at IS NOT NULL AND NOT (next_tags ? '已核实') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF input ? 'verified' AND NOT (next_tags ? '已核实') THEN next_tags:=next_tags||'"已核实"'::jsonb; END IF;
  IF s.verified_at IS NULL AND NOT (input ? 'verified') AND next_tags ? '已核实' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  changed:=ARRAY(SELECT key FROM jsonb_object_keys(input) key WHERE key NOT IN ('id','version') ORDER BY key);
  UPDATE biz_sample SET name=coalesce(btrim(input->>'name'),name),supplier_id=coalesce(input->>'supplierId',supplier_id),
    supplier=coalesce(factory,supplier),category_id=coalesce(input->>'categoryId',category_id),
    carrier=coalesce(input->>'carrier',carrier),tracking_number=coalesce(input->>'trackingNumber',tracking_number),
    shelf_id=coalesce(input->>'shelfId',shelf_id),status=coalesce(input->>'status',status),tags=next_tags,
    verified_by=CASE WHEN input ? 'verified' AND verified_at IS NULL THEN uid ELSE verified_by END,
    verified_at=CASE WHEN input ? 'verified' AND verified_at IS NULL THEN clock_timestamp() ELSE verified_at END,
    extra_data=extra_data||stage_sample_material(input,true),version=version+1,updated_at=now() WHERE id=s.id RETURNING * INTO s;
  IF input ? 'productImages' THEN
    UPDATE biz_sample_attachment SET deleted_at=now(),version=version+1,updated_at=now()
      WHERE sample_id=s.id AND metadata->>'kind'='product' AND deleted_at IS NULL;
    INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata,sort_order)
      SELECT gen_random_uuid()::text,s.id,f.key,jsonb_build_object('kind','product'),f.ord
      FROM jsonb_array_elements_text(input->'productImages') WITH ORDINALITY f(key,ord);
  END IF;
  IF input ? 'qualifications' THEN
    UPDATE biz_sample_attachment SET deleted_at=now(),version=version+1,updated_at=now()
      WHERE sample_id=s.id AND metadata->>'kind'='qualification' AND deleted_at IS NULL;
    INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata,sort_order)
      SELECT gen_random_uuid()::text,s.id,f.key,jsonb_build_object('kind','qualification'),f.ord
      FROM jsonb_array_elements_text(input->'qualifications') WITH ORDINALITY f(key,ord);
  END IF;
  RETURN jsonb_build_object('id',s.id,'code',s.code,'version',s.version,'status',s.status,'shelfId',s.shelf_id,
    'tags',s.tags,'verified',s.verified_at IS NOT NULL,'verifiedBy',s.verified_by,'verifiedAt',s.verified_at,
    'audit',jsonb_build_object('fields',changed));
END $$;

CREATE OR REPLACE FUNCTION stage_excel_commit_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  job biz_excel_import_job;
  log biz_excel_import_row_log;
  row_data jsonb;
  payload jsonb;
  field record;
  s biz_sample;
  supplier_name text;
  committed integer:=0;
  total integer;
  failed integer;
  mode text:=input->>'commitMode';
BEGIN
  IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR input-ARRAY['jobId','commitMode']<>'{}' OR mode NOT IN ('atomic','partial')
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:import:xlsx')) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT * INTO job FROM biz_excel_import_job WHERE id=input->>'jobId' AND actor_id=uid AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF job.status='committed' THEN RETURN jsonb_build_object('id',job.id,'jobId',job.id,'status',job.status)||job.summary; END IF;
  IF job.status<>'previewed' OR job.template_id<>'buyer_basics_v1' OR job.template_version<>1 THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  IF mode='atomic' AND EXISTS(SELECT FROM biz_excel_import_row_log WHERE job_id=job.id AND biz_excel_import_row_log.detail->'errors'<>'[]')
    THEN RAISE EXCEPTION 'INVALID_ROWS'; END IF;
  FOR log IN SELECT * FROM biz_excel_import_row_log WHERE job_id=job.id ORDER BY row_number FOR UPDATE LOOP
    row_data:=log.detail;
    IF row_data->'errors'<>'[]' OR row_data->>'status'='committed' THEN CONTINUE; END IF;
    BEGIN
      SELECT * INTO s FROM biz_sample WHERE id=row_data->>'sampleId' AND deleted_at IS NULL AND archived_at IS NULL FOR UPDATE;
      IF NOT FOUND OR NOT stage_sample_visible(uid,s,'sample:import:xlsx') OR NOT stage_sample_visible(uid,s,'sample:record:update')
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF s.version<>(row_data->>'expectedVersion')::integer THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      payload:=row_data->'payload';
      IF jsonb_typeof(payload) IS DISTINCT FROM 'object' OR payload-ARRAY['name','supplier_id','category_id','product_images',
        'product_parameters','sample_quantity','buyer_quoted_price','factory_endorsement','factory_credentials','factory_capacity',
        'remarks','courier_info']<>'{}' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      FOR field IN SELECT key,value FROM jsonb_each(payload) LOOP
        IF field.key IN ('name','supplier_id','category_id','product_parameters','factory_endorsement','factory_capacity','remarks','courier_info')
          AND jsonb_typeof(field.value)<>'string' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key='name' AND length(btrim(field.value#>>'{}')) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key IN ('product_parameters','factory_endorsement','remarks') AND length(field.value#>>'{}')>4000 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key IN ('factory_capacity','courier_info') AND length(field.value#>>'{}')>500 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key='sample_quantity' AND (jsonb_typeof(field.value)<>'number' OR (field.value#>>'{}')::numeric<>floor((field.value#>>'{}')::numeric)
          OR (field.value#>>'{}')::numeric NOT BETWEEN 1 AND 100000) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key='buyer_quoted_price' AND (jsonb_typeof(field.value)<>'number' OR (field.value#>>'{}')::numeric<0
          OR (field.value#>>'{}')::numeric>1000000000) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF field.key IN ('product_images','factory_credentials') THEN
          IF jsonb_typeof(field.value)<>'array' OR jsonb_array_length(field.value)>20 OR EXISTS(
            SELECT FROM jsonb_array_elements_text(field.value) f(key) LEFT JOIN biz_material_upload up ON up.object_key=key AND up.actor_id=uid
            WHERE up.id IS NULL AND f.key NOT IN (SELECT jsonb_array_elements_text(coalesce(s.extra_data->'product_images','[]')||coalesce(s.extra_data->'factory_credentials','[]'))))
            THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
          IF field.key='product_images' AND EXISTS(SELECT FROM jsonb_array_elements_text(field.value) f(key)
            JOIN biz_material_upload up ON up.object_key=key AND up.status='ready' WHERE up.mime NOT LIKE 'image/%') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        END IF;
      END LOOP;
      IF payload ? 'category_id' AND NOT EXISTS(SELECT FROM biz_category WHERE id=payload->>'category_id' AND deleted_at IS NULL)
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      supplier_name:=NULL;
      IF payload ? 'supplier_id' THEN
        SELECT name INTO supplier_name FROM biz_supplier WHERE id=payload->>'supplier_id' AND deleted_at IS NULL AND risk_status<>'blacklisted' FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      END IF;
      UPDATE biz_sample SET name=coalesce(payload->>'name',name),category_id=coalesce(payload->>'category_id',category_id),
        supplier_id=coalesce(payload->>'supplier_id',supplier_id),supplier=coalesce(supplier_name,supplier),
        extra_data=extra_data||(payload-ARRAY['name','supplier_id','category_id']),version=version+1,updated_at=now()
        WHERE id=s.id RETURNING * INTO s;
      IF payload ? 'product_images' THEN
        UPDATE biz_sample_attachment SET deleted_at=now(),version=version+1,updated_at=now() WHERE sample_id=s.id AND metadata->>'kind'='product' AND deleted_at IS NULL;
        INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata,sort_order)
        SELECT gen_random_uuid()::text,s.id,f.key,jsonb_build_object('kind','product'),f.ord
          FROM jsonb_array_elements_text(payload->'product_images') WITH ORDINALITY f(key,ord);
      END IF;
      IF payload ? 'factory_credentials' THEN
        UPDATE biz_sample_attachment SET deleted_at=now(),version=version+1,updated_at=now() WHERE sample_id=s.id AND metadata->>'kind'='qualification' AND deleted_at IS NULL;
        INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata,sort_order)
        SELECT gen_random_uuid()::text,s.id,f.key,jsonb_build_object('kind','qualification'),f.ord
          FROM jsonb_array_elements_text(payload->'factory_credentials') WITH ORDINALITY f(key,ord);
      END IF;
      INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
        VALUES(gen_random_uuid()::text,uid,'samples.update',s.id,jsonb_build_object('source','excel_import','jobId',job.id,
          'rowNumber',log.row_number,'fields',(SELECT coalesce(jsonb_agg(audit_field.key ORDER BY audit_field.key),'[]') FROM jsonb_object_keys(payload) audit_field(key))));
      row_data:=jsonb_set(row_data,'{status}','"committed"'); committed:=committed+1;
    EXCEPTION WHEN OTHERS THEN
      IF mode='atomic' OR SQLSTATE NOT IN ('P0001','23514','23503','22P02','22007','22008') THEN RAISE; END IF;
      row_data:=jsonb_set(row_data,'{status}','"invalid"');
      row_data:=jsonb_set(row_data,'{errors}',coalesce(row_data->'errors','[]')||to_jsonb(SQLERRM));
    END;
    UPDATE biz_excel_import_row_log SET status=row_data->>'status',detail=row_data,version=version+1,updated_at=now() WHERE id=log.id;
  END LOOP;
  SELECT count(*),count(*) FILTER(WHERE biz_excel_import_row_log.detail->'errors'<>'[]') INTO total,failed FROM biz_excel_import_row_log WHERE job_id=job.id;
  UPDATE biz_excel_import_job SET status='committed',summary=jsonb_build_object('total',total,'passed',total-failed,'failed',failed,'committed',committed),
    version=version+1,updated_at=now() WHERE id=job.id;
  RETURN jsonb_build_object('id',job.id,'jobId',job.id,'status','committed','total',total,'passed',total-failed,'failed',failed,'committed',committed,
    'audit',jsonb_build_object('total',total,'passed',total-failed,'failed',failed,'committed',committed));
END $$;

CREATE OR REPLACE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb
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
        coalesce(input->>'state','pending'),coalesce(input->>'note',''),coalesce(input->'evidenceFiles','[]'),uid) RETURNING * INTO b;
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
      UPDATE biz_receipt_batch SET sample_id=s.id,version=version+1 WHERE id=b.id RETURNING * INTO b;
    ELSE
      IF b.state NOT IN ('pending','late') THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
      SELECT * INTO category FROM biz_category WHERE id=s.category_id AND deleted_at IS NULL FOR SHARE;
      IF NOT FOUND OR nullif(btrim(category.code_prefix),'') IS NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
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
  RETURN jsonb_build_object('id',b.id,'receiptBatchId',b.id,'sampleId',b.sample_id,'state',b.state,'version',b.version,'quantity',b.quantity);
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_text_representation THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;
