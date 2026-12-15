-- Preserve the 033 authorization, attachment and idempotent dispatch contracts.
CREATE OR REPLACE FUNCTION stage_samples_legacy_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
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
    IF input ? 'categoryId' THEN
      PERFORM FROM biz_category WHERE id=input->>'categoryId' AND deleted_at IS NULL FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    END IF;
    IF input ? 'supplierId' THEN
      SELECT name INTO factory FROM biz_supplier WHERE id=input->>'supplierId'
        AND deleted_at IS NULL AND risk_status<>'blacklisted' FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    END IF;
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
  RETURN jsonb_build_object('id',sample.id,'code',sample.code,'version',sample.version)
    || CASE WHEN operation='samples.archive' THEN jsonb_build_object('audit',jsonb_build_object(
      'reason',input->>'reason','before',jsonb_build_object('archived',false),'after',jsonb_build_object('archived',true)))
      ELSE '{}'::jsonb END;
END $$;
