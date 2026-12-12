-- Stage 2 master data: category numbering prefixes and food flags, shelf
-- warehouse binding and enablement, and the supplier master file.
-- stage_master_v1 is SECURITY INVOKER and enforces authorization itself, so
-- direct SQL callers face the same rules as callers behind the Stage 2 gateway.

ALTER TABLE biz_category
  ADD COLUMN code_prefix text,
  ADD COLUMN is_food boolean NOT NULL DEFAULT false;
-- Inbound confirmation mints product codes as code_prefix || '-' || sequence.
ALTER TABLE biz_category ADD CHECK (code_prefix IS NULL OR code_prefix ~ '^[A-Z0-9]{1,16}$');
CREATE UNIQUE INDEX biz_category_active_prefix ON biz_category(code_prefix)
  WHERE code_prefix IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX biz_category_active_parent ON biz_category(parent_id) WHERE deleted_at IS NULL;

ALTER TABLE biz_shelf
  ADD COLUMN warehouse_id text REFERENCES gateway_workspace(workspace_id),
  ADD COLUMN enabled boolean NOT NULL DEFAULT true;
UPDATE biz_shelf SET warehouse_id=(SELECT workspace_id FROM gateway_workspace WHERE singleton)
  WHERE warehouse_id IS NULL;
CREATE INDEX biz_shelf_active_warehouse ON biz_shelf(warehouse_id) WHERE deleted_at IS NULL;

CREATE TABLE biz_supplier (
  id text PRIMARY KEY,
  name text NOT NULL,
  credit_code text CHECK (credit_code IS NULL OR credit_code ~ '^[0-9A-Z]{18}$'),
  factory_address text,
  contact_name text,
  qualifications jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(qualifications) = 'array'),
  risk_status text NOT NULL DEFAULT 'normal' CHECK (risk_status IN ('normal','risky','blacklisted')),
  service_fields jsonb NOT NULL DEFAULT '{}',
  sort_order double precision NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX biz_supplier_active_credit ON biz_supplier(credit_code)
  WHERE credit_code IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX biz_supplier_active_name ON biz_supplier(name) WHERE deleted_at IS NULL;

INSERT INTO sys_menu(id,parent_id,name,type,client_scope) VALUES
  ('warehouse:supplier:manage','warehouse','管理供应商','menu','both')
ON CONFLICT (id) DO NOTHING;
INSERT INTO sys_role_menu(id,role_id,menu_id)
SELECT r.id||'/'||m.id,r.id,m.id FROM sys_role r CROSS JOIN sys_menu m
WHERE m.id='warehouse:supplier:manage' AND r.id IN ('super_admin','warehouse_manager')
ON CONFLICT (role_id,menu_id) DO NOTHING;

-- Reads are open to warehouse users (sample:list:view); writes require the
-- matching manage menu. All writes are optimistic-lock versioned. The shared
-- dispatcher (stage_material_v1) wraps writes with idempotency and auditing.
CREATE FUNCTION stage_master_v1(uid text,operation text,input jsonb) RETURNS jsonb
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
REVOKE ALL ON FUNCTION stage_master_v1(text,text,jsonb) FROM PUBLIC;
