SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Independent and legacy workspaces still require a valid category.
CREATE OR REPLACE FUNCTION stage_inbound_missing(s biz_sample,c biz_category) RETURNS text[] LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
 SELECT CASE WHEN NOT (SELECT enabled FROM dossier_state) THEN dossier_old_missing(s,c)
   WHEN c.id IS NULL THEN ARRAY['样品分类']
   ELSE '{}'::text[] END
$$;

DO $migration$
DECLARE src text; gate text; old_code text;
BEGIN
  src:=pg_get_functiondef('dossier_old_missing(biz_sample,biz_category)'::regprocedure);
  gate:=$gate$IF nullif(btrim(c.code_prefix),'') IS NULL THEN missing:=array_append(missing,'品类编码前缀'); END IF;$gate$;
  IF strpos(src,gate)=0 THEN RAISE EXCEPTION 'Unexpected legacy readiness check'; END IF;
  EXECUTE replace(src,gate,'');

  -- Keep the existing product_code IS NULL guard and the shared, concurrent unit sequence.
  src:=pg_get_functiondef('stage_inbound_legacy_v1(text,text,jsonb)'::regprocedure);
  gate:=$gate$IF NOT FOUND OR nullif(btrim(category.code_prefix),'') IS NULL THEN$gate$;
  old_code:=$code$coalesce((SELECT code FROM wf_sample_intake_number WHERE sample_id=s.id),
          category.code_prefix||'-'||nextval('biz_unit_code_seq')::text)$code$;
  IF strpos(src,gate)=0 OR strpos(src,old_code)=0 THEN RAISE EXCEPTION 'Unexpected inbound numbering rule'; END IF;
  src:=replace(src,gate,'IF NOT FOUND THEN');
  src:=replace(src,old_code,$code$'SP-'||nextval('biz_unit_code_seq')::text$code$);
  src:=replace(src,$code$category.code_prefix||'-'||nextval('biz_unit_code_seq')$code$,
                   $code$'SP-'||nextval('biz_unit_code_seq')$code$);
  IF strpos(src,'category.code_prefix')<>0 THEN RAISE EXCEPTION 'Unexpected unit numbering rule'; END IF;
  EXECUTE src;
END $migration$;
