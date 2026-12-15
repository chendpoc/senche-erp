SET LOCAL search_path=senche,pg_catalog,pg_temp;

CREATE OR REPLACE FUNCTION stage_inbound_missing(s biz_sample,c biz_category) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE missing text[]:='{}'; fields jsonb:=stage_sample_material(s.extra_data,false);
BEGIN
  IF c.id IS NULL THEN RETURN ARRAY['样品分类']; END IF;
  IF nullif(btrim(c.code_prefix),'') IS NULL THEN missing:=array_append(missing,'品类编码前缀'); END IF;
  IF (c.inbound_forms?'supplier' OR s.supplier_id IS NOT NULL)
    AND NOT EXISTS(SELECT FROM biz_supplier WHERE id=s.supplier_id AND deleted_at IS NULL AND risk_status<>'blacklisted')
    THEN missing:=array_append(missing,'有效供应商'); END IF;
  IF c.inbound_forms?'spec' AND coalesce(nullif(btrim(fields->>'parameters'),''),nullif(btrim(fields->>'notes'),'')) IS NULL
    THEN missing:=array_append(missing,'产品规格参数'); END IF;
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
