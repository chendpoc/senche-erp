-- Web phase 3 master data: supplier enablement and qualification review with
-- history, category enablement, and detail projections (authorized related
-- samples, shelf contents and category usage stats). Supplier qualification
-- downloads open to any holder of the supplier manage grant, matching the
-- archive-view rule from SUP-002.

ALTER TABLE biz_supplier
  ADD COLUMN organization_code text CHECK (organization_code ~ '^[A-Z0-9-]{1,32}$'),
  ADD COLUMN capacity text CHECK (length(capacity)<=500),
  ADD COLUMN endorsement text CHECK (length(endorsement)<=500),
  ADD COLUMN enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN review_status text NOT NULL DEFAULT 'pending'
    CHECK (review_status IN ('pending','approved','incomplete'));
CREATE UNIQUE INDEX biz_supplier_org ON biz_supplier(organization_code) WHERE deleted_at IS NULL;
ALTER TABLE biz_category ADD COLUMN enabled boolean NOT NULL DEFAULT true;

-- Append-only review history: stale-version submissions are rejected before
-- the insert, so a conflict never overwrites or duplicates a saved conclusion.
CREATE TABLE biz_supplier_review (
  id text PRIMARY KEY,
  supplier_id text NOT NULL REFERENCES biz_supplier(id),
  conclusion text NOT NULL CHECK (conclusion IN ('approved','risky','incomplete')),
  note text NOT NULL DEFAULT '' CHECK (length(note)<=500),
  reviewer text NOT NULL REFERENCES sys_user(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON biz_supplier_review FROM PUBLIC;

-- Disabled suppliers stay on historical records but fail new confirmations,
-- exactly like blacklisted ones.
CREATE OR REPLACE FUNCTION stage_inbound_missing(s biz_sample,c biz_category) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE missing text[]:='{}'; fields jsonb:=stage_sample_material(s.extra_data,false);
BEGIN
  IF c.id IS NULL THEN RETURN ARRAY['样品分类']; END IF;
  IF nullif(btrim(c.code_prefix),'') IS NULL THEN missing:=array_append(missing,'品类编码前缀'); END IF;
  IF (c.inbound_forms?'supplier' OR s.supplier_id IS NOT NULL)
    AND NOT EXISTS(SELECT FROM biz_supplier WHERE id=s.supplier_id AND deleted_at IS NULL AND risk_status<>'blacklisted' AND enabled)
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

-- Extends the 042 revision: enabled flags, supplier review verb, review-status
-- filter, and permission-trimmed detail extras. All prior validation, row
-- locks and concurrency guards are preserved verbatim.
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
  visible_count integer;
  unit_count integer;
  conclusion text;
  note text;
BEGIN
  IF jsonb_typeof(input) IS DISTINCT FROM 'object'
    OR (operation !~ '^master\.(categories|shelves|suppliers)\.(list|get|lookup|create|update|delete)$'
      AND operation<>'master.suppliers.review')
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  entity:=split_part(operation,'.',2);
  verb:=split_part(operation,'.',3);
  permission:='warehouse:'||CASE entity WHEN 'categories' THEN 'category' WHEN 'shelves' THEN 'shelf'
    ELSE 'supplier' END||':manage';
  IF verb IN ('create','update','delete','review') OR (entity IN ('suppliers','shelves') AND verb IN ('get','list')) THEN
    IF NOT EXISTS(SELECT FROM stage_sample_grants(uid,permission)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  ELSIF NOT EXISTS(SELECT FROM stage_sample_grants(uid,'sample:list:view'))
    AND NOT EXISTS(SELECT FROM stage_sample_grants(uid,permission)) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT workspace_id INTO bound FROM gateway_workspace WHERE singleton;

  IF verb='get' THEN
    IF input-ARRAY['id']<>'{}' OR coalesce(input->>'id','')='' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    key_id:=input->>'id';
    IF entity='categories' THEN
      SELECT jsonb_build_object('id',c.id,'parentId',c.parent_id,'name',c.name,'codePrefix',c.code_prefix,
        'inboundForms',c.inbound_forms,'isFood',c.is_food,'enabled',c.enabled,
        'version',c.version,'createdAt',c.created_at,'updatedAt',c.updated_at)
        INTO result FROM biz_category c WHERE c.id=key_id AND c.deleted_at IS NULL;
    ELSIF entity='shelves' THEN
      SELECT jsonb_build_object('id',s.id,'code',s.code,'name',s.name,'area',s.area,'warehouseId',s.warehouse_id,
        'enabled',s.enabled,'stockCount',(SELECT count(*)::integer FROM biz_sample_unit u
          WHERE u.shelf_id=s.id AND u.deleted_at IS NULL AND u.status='stored'),
        'version',s.version,'createdAt',s.created_at,'updatedAt',s.updated_at)
        INTO result FROM biz_shelf s WHERE s.id=key_id AND s.deleted_at IS NULL;
    ELSE
      SELECT jsonb_build_object('id',p.id,'name',p.name,'creditCode',p.credit_code,'organizationCode',p.organization_code,'capacity',p.capacity,'endorsement',p.endorsement,'factoryAddress',p.factory_address,
        'contactName',p.contact_name,'qualifications',p.qualifications,'enabled',p.enabled,
        'reviewStatus',p.review_status,'riskStatus',p.risk_status,'version',p.version,
        'createdAt',p.created_at,'updatedAt',p.updated_at)
        INTO result FROM biz_supplier p WHERE p.id=key_id AND p.deleted_at IS NULL;
    END IF;
    IF result IS NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    -- Detail extras are trimmed by grant: without sample:list:view the caller
    -- gets neither related rows nor their total counts.
    IF entity='suppliers' THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'conclusion',r.conclusion,'note',r.note,
        'reviewerId',r.reviewer,'reviewerName',ur.name,'createdAt',r.created_at)
        ORDER BY r.created_at DESC),'[]')
        INTO items FROM biz_supplier_review r LEFT JOIN sys_user ur ON ur.id=r.reviewer
        WHERE r.supplier_id=key_id;
      result:=result||jsonb_build_object('reviews',items);
      IF EXISTS(SELECT FROM stage_sample_grants(uid,'sample:list:view')) THEN
        SELECT count(*)::integer INTO visible_count FROM biz_sample s
          WHERE s.supplier_id=key_id AND s.deleted_at IS NULL AND stage_sample_visible(uid,s,'sample:list:view');
        SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'code',v.code,'name',v.name,'status',v.status,
          'productCode',v.product_code) ORDER BY v.created_at DESC),'[]') INTO items
          FROM (SELECT s.* FROM biz_sample s WHERE s.supplier_id=key_id AND s.deleted_at IS NULL
            AND stage_sample_visible(uid,s,'sample:list:view') ORDER BY s.created_at DESC) v;
        result:=result||jsonb_build_object('sampleCount',visible_count,'samples',items);
      END IF;
    ELSIF entity='shelves' THEN
      IF EXISTS(SELECT FROM stage_sample_grants(uid,'sample:list:view')) THEN
        SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'code',v.code,'name',v.name,'status',v.status,
          'productCode',v.product_code,'units',v.units) ORDER BY v.id),'[]') INTO items
          FROM (SELECT s.id,s.code,s.name,s.status,s.product_code,count(u.id)::integer units
            FROM biz_sample s JOIN biz_sample_unit u ON u.sample_id=s.id AND u.deleted_at IS NULL AND u.status='stored'
            WHERE u.shelf_id=key_id AND s.deleted_at IS NULL AND stage_sample_visible(uid,s,'sample:list:view')
            GROUP BY s.id,s.code,s.name,s.status,s.product_code) v;
        result:=result||jsonb_build_object('samples',items);
      END IF;
    ELSE
      IF EXISTS(SELECT FROM stage_sample_grants(uid,'sample:list:view')) THEN
        SELECT count(*)::integer INTO visible_count FROM biz_sample s
          WHERE s.category_id=key_id AND s.deleted_at IS NULL AND stage_sample_visible(uid,s,'sample:list:view');
        SELECT count(*)::integer INTO unit_count FROM biz_sample_unit u JOIN biz_sample s ON s.id=u.sample_id
          WHERE s.category_id=key_id AND u.deleted_at IS NULL AND u.status='stored'
            AND stage_sample_visible(uid,s,'sample:list:view');
        result:=result||jsonb_build_object('stats',jsonb_build_object(
          'sampleCount',visible_count,'unitCount',unit_count));
      END IF;
    END IF;
    RETURN result;
  END IF;

  IF verb='lookup' THEN
    IF entity='categories' THEN
      IF input<>'{}' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      -- Selectors only offer enabled entries; disabled ones stay readable on
      -- historical records through get/list.
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'parentId',c.parent_id,'name',c.name,
        'codePrefix',c.code_prefix,'inboundForms',c.inbound_forms,'isFood',c.is_food) ORDER BY c.sort_order,c.id),'[]')
        INTO items FROM biz_category c WHERE c.deleted_at IS NULL AND c.enabled;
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
        INTO items FROM biz_supplier p WHERE p.deleted_at IS NULL AND p.enabled AND p.risk_status<>'blacklisted';
    END IF;
    RETURN jsonb_build_object('rows',items);
  END IF;

  IF verb='list' THEN
    page_no:=coalesce((input->>'page')::integer,1);
    page_size:=coalesce((input->>'pageSize')::integer,50);
    IF page_no NOT BETWEEN 1 AND 100000 OR page_size NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    search:=nullif(btrim(coalesce(input->>'search','')),'');
    IF entity='categories' THEN
      IF input-ARRAY['page','pageSize','parentId','search','enabled']<>'{}'
        OR (input?'parentId' AND input->>'parentId' IS NOT NULL AND jsonb_typeof(input->'parentId') IS DISTINCT FROM 'string')
        OR (input?'enabled' AND jsonb_typeof(input->'enabled') IS DISTINCT FROM 'boolean')
        THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      WITH found AS (
        SELECT c.* FROM biz_category c WHERE c.deleted_at IS NULL
          AND (NOT (input?'parentId') OR c.parent_id IS NOT DISTINCT FROM input->>'parentId')
          AND (NOT (input?'enabled') OR c.enabled=(input->>'enabled')::boolean)
          AND (search IS NULL OR position(lower(search) in lower(c.name))>0)
          ORDER BY c.sort_order,c.id LIMIT page_size+1 OFFSET (page_no-1)*page_size
      ), numbered AS (SELECT found.*,row_number() OVER (ORDER BY sort_order,id) n FROM found)
      SELECT jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('id',id,'parentId',parent_id,
          'name',name,'codePrefix',code_prefix,'inboundForms',inbound_forms,'isFood',is_food,'enabled',enabled,
          'version',version,'createdAt',created_at,'updatedAt',updated_at) ORDER BY n) FILTER (WHERE n<=page_size),'[]'),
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
    IF input-ARRAY['page','pageSize','riskStatus','reviewStatus','enabled','search','creditCode']<>'{}'
      OR (input?'riskStatus' AND (jsonb_typeof(input->'riskStatus') IS DISTINCT FROM 'string'
        OR input->>'riskStatus' NOT IN ('normal','risky','blacklisted')))
      OR (input?'reviewStatus' AND (jsonb_typeof(input->'reviewStatus') IS DISTINCT FROM 'string'
        OR input->>'reviewStatus' NOT IN ('pending','approved','incomplete')))
      OR (input?'enabled' AND jsonb_typeof(input->'enabled') IS DISTINCT FROM 'boolean')
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    WITH found AS (
      SELECT p.* FROM biz_supplier p WHERE p.deleted_at IS NULL
        AND (input->>'riskStatus' IS NULL OR p.risk_status=input->>'riskStatus')
        AND (input->>'creditCode' IS NULL OR position(upper(input->>'creditCode') in p.credit_code)>0
          OR position(upper(input->>'creditCode') in p.organization_code)>0)
        AND (input->>'reviewStatus' IS NULL OR p.review_status=input->>'reviewStatus')
        AND (NOT (input?'enabled') OR p.enabled=(input->>'enabled')::boolean)
        AND (search IS NULL OR position(lower(search) in lower(p.name))>0
          OR position(lower(search) in lower(coalesce(p.credit_code,'')))>0)
        ORDER BY p.sort_order,p.id LIMIT page_size+1 OFFSET (page_no-1)*page_size
    ), numbered AS (SELECT found.*,row_number() OVER (ORDER BY sort_order,id) n FROM found)
    SELECT jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,
        'creditCode',credit_code,'organizationCode',organization_code,'capacity',capacity,'endorsement',endorsement,'factoryAddress',factory_address,'contactName',contact_name,
        'qualifications',qualifications,'enabled',enabled,'reviewStatus',review_status,'riskStatus',risk_status,
        'version',version,'createdAt',created_at,'updatedAt',updated_at) ORDER BY n) FILTER (WHERE n<=page_size),'[]'),
      'page',page_no,'pageSize',page_size,'hasMore',count(*)>page_size) INTO result FROM numbered;
    RETURN result;
  END IF;

  -- Qualification review: one version-checked transition plus its history row
  -- in the same transaction. A stale version rejects before any insert, so a
  -- conflict never covers an already saved conclusion.
  IF verb='review' THEN
    IF input-ARRAY['id','version','conclusion','note']<>'{}'
      OR coalesce(input->>'id','') !~ '^[a-zA-Z0-9_.:/-]{1,128}$'
      OR coalesce(input->>'version','') !~ '^[1-9][0-9]{0,8}$'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    conclusion:=input->>'conclusion';
    IF conclusion IS NULL OR conclusion NOT IN ('approved','risky','incomplete') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    note:=btrim(coalesce(input->>'note',''));
    IF length(note)>500 OR (conclusion<>'approved' AND note='') THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    expected:=(input->>'version')::integer;
    key_id:=input->>'id';
    SELECT to_jsonb(p) INTO current_row FROM biz_supplier p
      WHERE p.id=key_id AND p.version=expected AND p.deleted_at IS NULL FOR UPDATE;
    IF current_row IS NULL THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
    INSERT INTO biz_supplier_review(id,supplier_id,conclusion,note,reviewer)
      VALUES(gen_random_uuid()::text,key_id,conclusion,note,uid);
    UPDATE biz_supplier SET
      review_status=CASE conclusion WHEN 'approved' THEN 'approved' WHEN 'incomplete' THEN 'incomplete'
        ELSE review_status END,
      risk_status=CASE WHEN conclusion='risky' THEN 'risky' ELSE risk_status END,
      version=version+1,updated_at=now() WHERE id=key_id RETURNING version INTO new_version;
    RETURN jsonb_build_object('id',key_id,'version',new_version,'audit',jsonb_build_object(
      'before',current_row-'qualifications','after',input-'qualifications'-'version'));
  END IF;

  -- Write validation: strict key allowlist, identifier and version shapes.
  allowed:=CASE verb WHEN 'delete' THEN ARRAY['id','version'] ELSE
    (CASE entity WHEN 'categories' THEN ARRAY['id','name','parentId','codePrefix','isFood','inboundForms','enabled']
      WHEN 'shelves' THEN ARRAY['id','code','name','area','warehouseId','enabled']
      ELSE ARRAY['id','name','creditCode','organizationCode','capacity','endorsement','factoryAddress','contactName','qualifications','riskStatus','enabled'] END)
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
    IF input?'enabled' AND jsonb_typeof(input->'enabled') IS DISTINCT FROM 'boolean'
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
    IF input?'enabled' AND jsonb_typeof(input->'enabled') IS DISTINCT FROM 'boolean'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF input?'riskStatus' AND (jsonb_typeof(input->'riskStatus') IS DISTINCT FROM 'string'
      OR input->>'riskStatus' NOT IN ('normal','risky','blacklisted')) THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF input?'qualifications' AND (jsonb_typeof(input->'qualifications') IS DISTINCT FROM 'array'
      OR jsonb_array_length(input->'qualifications')>20 OR EXISTS(SELECT FROM jsonb_array_elements(input->'qualifications') q
        WHERE jsonb_typeof(q) IS DISTINCT FROM 'string' OR NOT EXISTS(SELECT FROM biz_material_upload up
          WHERE up.object_key=(q#>>'{}') AND up.status='ready' AND (up.actor_id=uid OR EXISTS(
            SELECT FROM biz_supplier owner WHERE owner.id=input->>'id' AND owner.qualifications ? up.object_key)))))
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
      INSERT INTO biz_category(id,parent_id,name,code_prefix,is_food,inbound_forms,enabled)
        VALUES(key_id,parent,btrim(input->>'name'),input->>'codePrefix',coalesce((input->>'isFood')::boolean,false),
          coalesce(input->'inboundForms','[]'::jsonb),coalesce((input->>'enabled')::boolean,true))
        RETURNING version INTO new_version;
    ELSE
      UPDATE biz_category SET
        name=CASE WHEN input?'name' THEN btrim(input->>'name') ELSE name END,
        parent_id=CASE WHEN input?'parentId' THEN parent ELSE parent_id END,
        code_prefix=CASE WHEN input?'codePrefix' THEN input->>'codePrefix' ELSE code_prefix END,
        inbound_forms=coalesce(input->'inboundForms',inbound_forms),
        is_food=CASE WHEN input?'isFood' THEN (input->>'isFood')::boolean ELSE is_food END,
        enabled=CASE WHEN input?'enabled' THEN (input->>'enabled')::boolean ELSE enabled END,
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
      INSERT INTO biz_supplier(id,name,organization_code,capacity,endorsement,credit_code,factory_address,contact_name,qualifications,risk_status,enabled)
        VALUES(key_id,btrim(input->>'name'),nullif(input->>'organizationCode',''),input->>'capacity',input->>'endorsement',input->>'creditCode',input->>'factoryAddress',input->>'contactName',
          coalesce(input->'qualifications','[]'::jsonb),coalesce(input->>'riskStatus','normal'),
          coalesce((input->>'enabled')::boolean,true))
        RETURNING version INTO new_version;
    ELSE
      UPDATE biz_supplier SET
        name=CASE WHEN input?'name' THEN btrim(input->>'name') ELSE name END,
        organization_code=CASE WHEN input?'organizationCode' THEN nullif(input->>'organizationCode','') ELSE organization_code END,
        capacity=CASE WHEN input?'capacity' THEN input->>'capacity' ELSE capacity END,
        endorsement=CASE WHEN input?'endorsement' THEN input->>'endorsement' ELSE endorsement END,
        credit_code=CASE WHEN input?'creditCode' THEN input->>'creditCode' ELSE credit_code END,
        factory_address=CASE WHEN input?'factoryAddress' THEN input->>'factoryAddress' ELSE factory_address END,
        contact_name=CASE WHEN input?'contactName' THEN input->>'contactName' ELSE contact_name END,
        qualifications=CASE WHEN input?'qualifications' THEN input->'qualifications' ELSE qualifications END,
        risk_status=CASE WHEN input?'riskStatus' THEN input->>'riskStatus' ELSE risk_status END,
        enabled=CASE WHEN input?'enabled' THEN (input->>'enabled')::boolean ELSE enabled END,
        version=version+1,updated_at=now() WHERE id=key_id RETURNING version INTO new_version;
    END IF;
  END IF;
  RETURN jsonb_build_object('id',key_id,'version',new_version,'audit',jsonb_build_object(
      'before',current_row-'qualifications','after',input-'qualifications'-'version'));
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'ALREADY_EXISTS';
  WHEN foreign_key_violation OR check_violation OR not_null_violation OR invalid_text_representation
    OR numeric_value_out_of_range OR datetime_field_overflow OR invalid_datetime_format
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
END
$master$;
REVOKE ALL ON FUNCTION stage_master_v1(text,text,jsonb) FROM PUBLIC;

-- Identical to the 035 dispatcher except uploads.download additionally serves
-- object keys referenced by a supplier qualification to holders of the
-- supplier manage grant (SUP-002: authorized viewers may preview/download).
CREATE OR REPLACE FUNCTION stage_material_v1(ws text,uid text,client text,op text,body jsonb,k text,fp text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE answer jsonb; prior sys_idempotency_key%ROWTYPE; writing boolean; upload biz_material_upload%ROWTYPE;
BEGIN
  IF client NOT IN ('web','miniprogram') OR jsonb_typeof(body) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  PERFORM set_config('senche.client_scope',client,true);
  PERFORM pg_advisory_xact_lock_shared(78401103);
  writing:=split_part(op,'.',array_length(string_to_array(op,'.'),1)) NOT IN
    ('list','get','detail','quick','pool','options','tree','lookup','unclaimed','batches','reconcile',
     'resolve','export','ledger','templateContext','result','download');
  IF writing THEN
    IF coalesce(k,'') !~ '^[A-Za-z0-9._:-]{1,128}$' OR coalesce(fp,'') !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'INVALID_IDEMPOTENCY_KEY'; END IF;
    SELECT encode(sha256(convert_to(concat_ws('/',fp,client,u.token_version,u.dept_id,
      (SELECT jsonb_agg(jsonb_build_array(r.id,r.version,r.data_scope,m.id,m.version) ORDER BY r.id,m.id)
       FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
       JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
       JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL AND m.client_scope IN ('both',client)
       WHERE ur.user_id=uid AND ur.deleted_at IS NULL)),'UTF8')),'hex') INTO fp FROM sys_user u WHERE u.id=uid;
    PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('/',ws,uid,op,k),0));
    SELECT * INTO prior FROM sys_idempotency_key WHERE workspace_id=ws AND actor_id=uid AND operation=op AND request_key=k FOR UPDATE;
    IF FOUND AND prior.expires_at>clock_timestamp() THEN
      IF prior.payload_digest<>fp THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
      IF split_part(op,'.',1) IN ('samples','inbound') AND EXISTS(
        SELECT FROM jsonb_array_elements_text(CASE WHEN op='samples.reassign' THEN prior.response->'ids'
          WHEN op LIKE 'samples.%' THEN jsonb_build_array(prior.response->>'id')
          ELSE coalesce((SELECT jsonb_build_array(b.sample_id) FROM biz_receipt_batch b WHERE b.id=prior.response->>'id' AND b.sample_id IS NOT NULL),'[]') END) ref(sid)
        WHERE NOT EXISTS(SELECT FROM biz_sample s WHERE s.id=ref.sid AND stage_sample_visible(uid,s,'sample:list:view'))
      ) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF op LIKE 'uploads.%' THEN
        SELECT * INTO upload FROM biz_material_upload WHERE id=prior.response->>'id' AND actor_id=uid;
        IF NOT FOUND OR (upload.sample_id IS NOT NULL AND NOT EXISTS(
          SELECT FROM biz_sample s WHERE s.id=upload.sample_id AND stage_sample_visible(uid,s,'sample:record:update')))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
        IF op='uploads.allocate' THEN
          IF upload.status='ready' THEN
            RETURN jsonb_build_object('id',upload.id,'object_key',upload.object_key,'status',upload.status);
          END IF;
          IF upload.status='pending' AND upload.created_at>clock_timestamp()-interval '2 minutes' THEN
            RETURN jsonb_build_object('id',upload.id,'status','pending');
          END IF;
          -- Fence stale attempts without reusing their storage paths. Failed rows retain
          -- the original staging key for orphan reconciliation.
          UPDATE biz_material_upload SET status='failed' WHERE id=upload.id AND status='pending'
            RETURNING * INTO upload;
          IF NOT FOUND THEN
            SELECT * INTO upload FROM biz_material_upload WHERE id=prior.response->>'id';
            IF upload.status='ready' THEN
              RETURN jsonb_build_object('id',upload.id,'object_key',upload.object_key,'status',upload.status);
            END IF;
          END IF;
        ELSE
          RETURN prior.response;
        END IF;
      ELSE
        RETURN prior.response;
      END IF;
    END IF;
  ELSIF k IS NOT NULL THEN RAISE EXCEPTION 'INVALID_ARGUMENT';
  END IF;
  CASE split_part(op,'.',1)
    WHEN 'uploads' THEN
      IF NOT EXISTS(SELECT FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
        JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL
        WHERE ur.user_id=uid AND ur.deleted_at IS NULL AND m.id IN ('sample:record:create','sample:record:update','inbound:receive','warehouse:supplier:manage') AND m.client_scope IN ('both',client))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF op='uploads.allocate' THEN
        IF coalesce(body->>'mime','') NOT IN ('image/jpeg','image/png','image/webp','application/pdf') OR coalesce(body->>'bytes','') !~ '^[1-9][0-9]{0,7}$'
          OR coalesce(body->>'content_digest','') !~ '^[a-f0-9]{64}$'
          OR (body->>'bytes')::int>10485760 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        IF body->>'sample_id' IS NOT NULL AND NOT EXISTS(
          SELECT FROM biz_sample s WHERE s.id=body->>'sample_id' AND stage_sample_visible(uid,s,'sample:record:update'))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
        INSERT INTO biz_material_upload(id,actor_id,object_key,staging_key,mime,bytes,status,sample_id)
          SELECT gen_random_uuid()::text,uid,path.key,path.key,body->>'mime',(body->>'bytes')::int,'pending',body->>'sample_id'
          FROM (SELECT 'material/'||ws||'/'||gen_random_uuid()::text AS key) path
          RETURNING jsonb_build_object('id',id,'object_key',object_key,'status',status,'sample_id',sample_id) INTO answer;
      ELSIF op='uploads.complete' THEN
        IF coalesce(body->>'file_id','') !~ '^cloud://' OR length(body->>'file_id')>2048 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        SELECT * INTO upload FROM biz_material_upload WHERE actor_id=uid AND staging_key=body->>'object_key' AND status='pending' FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
        IF upload.sample_id IS NOT NULL AND NOT EXISTS(
          SELECT FROM biz_sample s WHERE s.id=upload.sample_id AND stage_sample_visible(uid,s,'sample:record:update'))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
        UPDATE biz_material_upload SET object_key=body->>'file_id',file_id=body->>'file_id',status='ready'
          WHERE id=upload.id RETURNING jsonb_build_object('id',id,'object_key',object_key,'status',status) INTO answer;
      ELSIF op='uploads.abort' THEN
        UPDATE biz_material_upload SET status='failed' WHERE actor_id=uid AND staging_key=body->>'object_key' AND status='pending'
          RETURNING jsonb_build_object('id',id,'status',status) INTO answer;
        IF answer IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
      ELSIF op='uploads.download' THEN
        SELECT * INTO upload FROM biz_material_upload WHERE object_key=body->>'object_key' AND status='ready';
        IF NOT FOUND OR NOT EXISTS(
          SELECT 1 WHERE (upload.actor_id=uid AND (upload.sample_id IS NULL OR EXISTS(
            SELECT FROM biz_sample s WHERE s.id=upload.sample_id AND stage_sample_visible(uid,s,'sample:list:view'))))
          OR EXISTS(SELECT FROM biz_sample_attachment a JOIN biz_sample s ON s.id=a.sample_id
            WHERE a.file_id=upload.object_key AND a.deleted_at IS NULL AND stage_sample_visible(uid,s,'sample:list:view'))
          OR EXISTS(SELECT FROM biz_supplier p WHERE p.deleted_at IS NULL AND p.qualifications ? upload.object_key
            AND EXISTS(SELECT FROM stage_sample_grants(uid,'warehouse:supplier:manage'))))
        THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
        answer:=jsonb_build_object('object_key',upload.object_key,'mime',upload.mime,'bytes',upload.bytes);
      ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
      END IF;
    WHEN 'master' THEN answer:=stage_master_v1(uid,op,body);
    WHEN 'samples' THEN
      IF op='samples.update' THEN answer:=stage_sample_update_v1(uid,body); ELSE answer:=stage_samples_v1(uid,op,body); END IF;
    WHEN 'inbound' THEN answer:=stage_inbound_v1(uid,op,body);
    WHEN 'qrcode' THEN IF op='qrcode.resolve' THEN answer:=stage_qrcode_v1(uid,body); ELSE RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    WHEN 'audit' THEN answer:=stage_audit_v1(uid,op,body);
    WHEN 'excel' THEN answer:=stage_excel_v1(uid,op,body);
    WHEN 'operations' THEN IF op='operations.result' THEN answer:=stage_operation_result_v1(uid,body); ELSE RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
  END CASE;
  IF writing THEN
    INSERT INTO sys_idempotency_key VALUES(ws,uid,op,k,fp,answer,clock_timestamp()+interval '24 hours')
      ON CONFLICT(workspace_id,actor_id,operation,request_key) DO UPDATE SET response=excluded.response,payload_digest=excluded.payload_digest,expires_at=excluded.expires_at;
    INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES(gen_random_uuid()::text,uid,op,
      coalesce(answer->>'id',body->>'id'),coalesce(answer->'audit','{}'));
  END IF;
  RETURN answer;
END $$;
REVOKE ALL ON FUNCTION stage_material_v1(text,text,text,text,jsonb,text,text) FROM PUBLIC;

-- Historical links stay readable. Recheck only new associations under a row lock.
CREATE FUNCTION check_sample_master_links() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  IF NEW.supplier_id IS NOT NULL AND NEW.supplier_id IS DISTINCT FROM OLD.supplier_id THEN
    PERFORM FROM biz_supplier WHERE id=NEW.supplier_id AND enabled AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  END IF;
  IF NEW.category_id IS NOT NULL AND NEW.category_id IS DISTINCT FROM OLD.category_id THEN
    PERFORM FROM biz_category WHERE id=NEW.category_id AND enabled AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sample_master_links BEFORE INSERT OR UPDATE OF supplier_id,category_id ON biz_sample
  FOR EACH ROW EXECUTE FUNCTION check_sample_master_links();
