SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Keep both installed dispatchers' locking and idempotency logic intact.
CREATE FUNCTION stage_enable_office_mime() RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE source text:=pg_get_functiondef('senche.stage_material_v1(text,text,text,text,jsonb,text,text)'::regprocedure);
  original text:=$old$'image/webp','application/pdf')$old$;
BEGIN
  IF position('application/msword' in source)>0 THEN RETURN; END IF;
  IF position(original in source)=0 THEN RAISE EXCEPTION 'Unexpected upload dispatcher'; END IF;
  EXECUTE replace(source,original,$new$'image/webp','application/pdf','application/msword','application/vnd.ms-excel','application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation')$new$);
END $$;
REVOKE ALL ON FUNCTION stage_enable_office_mime() FROM PUBLIC;
DO $$ BEGIN PERFORM senche.stage_enable_office_mime(); END $$;

CREATE OR REPLACE FUNCTION stage_sample_material(fields jsonb, storing boolean) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(jsonb_object_agg(CASE WHEN storing THEN stored ELSE api END,fields->(CASE WHEN storing THEN api ELSE stored END)),'{}')
  FROM (VALUES ('productImages','product_images'),('photoKinds','photo_kinds'),('parameters','product_parameters'),('quantity','sample_quantity'),
    ('referencePrice','buyer_quoted_price'),('factoryEndorsement','factory_endorsement'),('qualifications','factory_credentials'),
    ('capacity','factory_capacity'),('notes','remarks'),('documents','sample_documents')) AS keys(api,stored)
  WHERE fields ? (CASE WHEN storing THEN api ELSE stored END) AND (NOT storing OR api<>'documents')
$$;

CREATE FUNCTION stage_store_documents(uid text,sid text,docs jsonb) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE doc jsonb; asset biz_material_upload;
BEGIN
  IF jsonb_typeof(docs) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF jsonb_array_length(docs)>10 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  FOR doc IN SELECT value FROM jsonb_array_elements(docs) LOOP
    IF jsonb_typeof(doc) IS DISTINCT FROM 'object' OR jsonb_typeof(doc->'name') IS DISTINCT FROM 'string'
      OR jsonb_typeof(doc->'fileId') IS DISTINCT FROM 'string' OR doc-ARRAY['name','fileId']<>'{}'
      OR length(doc->>'name') NOT BETWEEN 5 AND 180 OR doc->>'name' ~ '[[:cntrl:]/\\]'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    SELECT * INTO asset FROM biz_material_upload u WHERE u.object_key=doc->>'fileId' AND u.status='ready'
      AND (u.sample_id=sid OR (u.sample_id IS NULL AND u.actor_id=uid))
      AND (u.actor_id=uid OR EXISTS(SELECT FROM biz_sample_attachment a WHERE a.sample_id=sid
        AND a.file_id=u.object_key AND a.deleted_at IS NULL AND a.metadata->>'kind'='document')) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF lower(substring(doc->>'name' from '[.]([a-zA-Z0-9]+)$')) IS DISTINCT FROM (CASE asset.mime
      WHEN 'application/pdf' THEN 'pdf' WHEN 'application/msword' THEN 'doc'
      WHEN 'application/vnd.ms-excel' THEN 'xls' WHEN 'application/vnd.ms-powerpoint' THEN 'ppt'
      WHEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' THEN 'docx'
      WHEN 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' THEN 'xlsx'
      WHEN 'application/vnd.openxmlformats-officedocument.presentationml.presentation' THEN 'pptx'
      ELSE NULL END) OR lower(doc->>'name') !~ '[.](docx?|xlsx?|pptx?|pdf)$' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    UPDATE biz_material_upload SET sample_id=sid WHERE id=asset.id AND sample_id IS NULL;
  END LOOP;
  UPDATE biz_sample_attachment SET deleted_at=now(),version=version+1,updated_at=now()
    WHERE sample_id=sid AND metadata->>'kind'='document' AND deleted_at IS NULL;
  INSERT INTO biz_sample_attachment(id,sample_id,file_id,metadata,sort_order)
    SELECT gen_random_uuid()::text,sid,f.item->>'fileId',jsonb_build_object('kind','document','name',f.item->>'name'),f.ord
      FROM jsonb_array_elements(docs) WITH ORDINALITY f(item,ord);
  UPDATE biz_sample SET extra_data=jsonb_set(extra_data,'{sample_documents}',docs) WHERE id=sid;
END $$;

ALTER FUNCTION stage_samples_legacy_v1(text,text,jsonb) RENAME TO stage_samples_before_documents;
CREATE FUNCTION stage_samples_legacy_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF operation='samples.create' AND input#>'{material,documents}' IS NOT NULL THEN
    result:=stage_samples_before_documents(uid,operation,input #- '{material,documents}');
    PERFORM stage_store_documents(uid,result->>'id',input#>'{material,documents}');
    RETURN result;
  END IF;
  RETURN stage_samples_before_documents(uid,operation,input);
END $$;

ALTER FUNCTION stage_sample_edit_v1(text,jsonb) RENAME TO stage_sample_edit_before_documents;
CREATE FUNCTION stage_sample_edit_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  result:=stage_sample_edit_before_documents(uid,input-'documents');
  IF input ? 'documents' THEN PERFORM stage_store_documents(uid,input->>'id',input->'documents'); END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION stage_store_documents(text,text,jsonb),stage_samples_legacy_v1(text,text,jsonb),
  stage_sample_edit_v1(text,jsonb) FROM PUBLIC;
