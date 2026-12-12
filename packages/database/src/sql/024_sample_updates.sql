ALTER TABLE biz_sample
  ADD COLUMN shelf_id text REFERENCES biz_shelf,
  ADD COLUMN tags jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(tags)='array'),
  ADD COLUMN verified_by text REFERENCES sys_user,
  ADD COLUMN verified_at timestamptz,
  ADD CHECK(num_nonnulls(verified_by,verified_at) IN (0,2));
CREATE INDEX biz_sample_shelf ON biz_sample(shelf_id) WHERE deleted_at IS NULL;
CREATE INDEX biz_sample_tags ON biz_sample USING gin(tags);

INSERT INTO sys_menu(id,parent_id,name,type,client_scope) VALUES
 ('sample:verify','sample:list:view','核实样品','action','both'),
 ('sample:location:update','sample:list:view','调整货位与封存','action','both') ON CONFLICT(id) DO NOTHING;
INSERT INTO sys_role_menu(id,role_id,menu_id)
SELECT r.id||'/'||m.id,r.id,m.id FROM sys_role r CROSS JOIN sys_menu m
WHERE r.id IN ('super_admin','warehouse_manager','warehouse_operator')
  AND m.id IN ('sample:verify','sample:location:update')
ON CONFLICT(role_id,menu_id) DO NOTHING;

UPDATE biz_sample s SET shelf_id=(SELECT b.original_shelf_id FROM biz_receipt_batch b WHERE b.sample_id=s.id AND b.state='confirmed'
  ORDER BY b.confirmed_at DESC,b.id DESC LIMIT 1),status='stored'
WHERE s.shelf_id IS NULL AND EXISTS(SELECT FROM biz_receipt_batch b WHERE b.sample_id=s.id AND b.state='confirmed');

CREATE OR REPLACE FUNCTION stage_sample_receipt_update() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  UPDATE biz_sample SET shelf_id=NEW.original_shelf_id,status='stored',version=version+1,updated_at=now()
  WHERE id=NEW.sample_id AND archived_at IS NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER sample_receipt_update AFTER UPDATE OF state ON biz_receipt_batch
FOR EACH ROW WHEN(OLD.state IS DISTINCT FROM NEW.state AND NEW.state='confirmed')
EXECUTE FUNCTION stage_sample_receipt_update();

CREATE OR REPLACE FUNCTION stage_sample_projection(s biz_sample, uid text) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  result:=jsonb_build_object('id',s.id,'name',s.name,'code',s.code,'productCode',s.product_code,'qrCode',s.qr_code,'status',s.status,'categoryId',s.category_id,
    'deliveryMode',s.delivery_mode,'archivedAt',s.archived_at,'version',s.version,'shelfId',s.shelf_id,'tags',s.tags,
    'verified',s.verified_at IS NOT NULL,'verifiedBy',s.verified_by,'verifiedAt',s.verified_at);
  IF stage_sample_blind(uid) THEN RETURN result; END IF;
  RETURN result || jsonb_build_object('supplierId',s.supplier_id,'supplier',s.supplier,'carrier',s.carrier,
    'trackingNumber',s.tracking_number,'ownerId',s.owner_id,'ownerName',(SELECT u.name FROM sys_user u WHERE u.id=s.owner_id),
    'submitterId',s.extra_data->>'submitterId','submitterName',(SELECT u.name FROM sys_user u WHERE u.id=s.extra_data->>'submitterId'),
    'material',stage_sample_material(s.extra_data,false));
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

REVOKE ALL ON FUNCTION stage_sample_update_v1(text,jsonb) FROM PUBLIC;
