SET LOCAL search_path=senche,pg_catalog,pg_temp;

CREATE OR REPLACE FUNCTION stage_sample_material(fields jsonb, storing boolean) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(jsonb_object_agg(CASE WHEN storing THEN stored ELSE api END,fields->(CASE WHEN storing THEN api ELSE stored END)),'{}')
  FROM (VALUES ('productImages','product_images'),('photoKinds','photo_kinds'),('parameters','product_parameters'),('quantity','sample_quantity'),
    ('referencePrice','buyer_quoted_price'),('factoryEndorsement','factory_endorsement'),('qualifications','factory_credentials'),
    ('capacity','factory_capacity'),('notes','remarks')) AS keys(api,stored)
  WHERE fields ? (CASE WHEN storing THEN api ELSE stored END)
$$;

-- Called only after the existing version, ownership and ready-file checks, in the same transaction.
CREATE FUNCTION stage_store_photo_kinds(sample_id text, images jsonb, kinds jsonb) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  IF jsonb_typeof(kinds) IS DISTINCT FROM 'array' OR jsonb_typeof(images) IS DISTINCT FROM 'array'
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF jsonb_array_length(kinds)<>jsonb_array_length(images) OR EXISTS (
    SELECT FROM jsonb_array_elements_text(kinds) k(val) WHERE val IS NULL OR
      val NOT IN ('','样品实拍','包装','标签','资质','检测报告'))
    THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  UPDATE biz_sample SET extra_data=jsonb_set(extra_data,'{photo_kinds}',kinds) WHERE id=sample_id;
END $$;

ALTER FUNCTION stage_samples_legacy_v1(text,text,jsonb) RENAME TO stage_samples_before_photo_kinds;
CREATE FUNCTION stage_samples_legacy_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  IF operation='samples.create' AND input#>'{material,photoKinds}' IS NOT NULL THEN
    result:=stage_samples_before_photo_kinds(uid,operation,input #- '{material,photoKinds}');
    PERFORM stage_store_photo_kinds(result->>'id',input#>'{material,productImages}',input#>'{material,photoKinds}');
    RETURN result;
  END IF;
  RETURN stage_samples_before_photo_kinds(uid,operation,input);
END $$;

ALTER FUNCTION stage_sample_edit_v1(text,jsonb) RENAME TO stage_sample_edit_before_photo_kinds;
CREATE FUNCTION stage_sample_edit_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb; previous jsonb; kinds jsonb:=input->'photoKinds';
BEGIN
  IF input ? 'productImages' AND kinds IS NULL THEN
    SELECT extra_data INTO previous FROM biz_sample WHERE id=input->>'id';
  END IF;
  result:=stage_sample_edit_before_photo_kinds(uid,input-'photoKinds');
  -- Older clients send only images. Match duplicate file IDs by occurrence.
  IF previous ? 'photo_kinds' THEN
    WITH old_images AS (
      SELECT value,ord,row_number() OVER (PARTITION BY value ORDER BY ord) AS occurrence
      FROM jsonb_array_elements(previous->'product_images') WITH ORDINALITY AS f(value,ord)
    ), new_images AS (
      SELECT value,ord,row_number() OVER (PARTITION BY value ORDER BY ord) AS occurrence
      FROM jsonb_array_elements(input->'productImages') WITH ORDINALITY AS f(value,ord)
    )
    SELECT coalesce(jsonb_agg(coalesce(previous->'photo_kinds'->>(o.ord::int-1),'') ORDER BY n.ord),'[]')
    INTO kinds FROM new_images n LEFT JOIN old_images o USING(value,occurrence);
  END IF;
  IF kinds IS NOT NULL THEN PERFORM stage_store_photo_kinds(input->>'id',input->'productImages',kinds); END IF;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION stage_store_photo_kinds(text,jsonb,jsonb),stage_samples_legacy_v1(text,text,jsonb),
  stage_sample_edit_v1(text,jsonb) FROM PUBLIC;
