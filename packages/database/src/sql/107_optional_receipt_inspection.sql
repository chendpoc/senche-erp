SET LOCAL search_path=senche,pg_catalog,pg_temp;
DO $migration$
DECLARE src text; gate text;
BEGIN
  src:=pg_get_functiondef('stage_inbound_legacy_v1(text,text,jsonb)'::regprocedure);
  gate:=$gate$IF last_check.outcome IS DISTINCT FROM 'passed' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;$gate$;
  IF strpos(src,gate)=0 THEN RAISE EXCEPTION 'Unexpected inspection rule in stage_inbound_legacy_v1(text,text,jsonb)'; END IF;
  EXECUTE replace(src,gate,'');
  src:=pg_get_functiondef('stage_sample_projection(biz_sample,text)'::regprocedure);
  gate:=$gate$WHEN NOT batches @> '[{"outcome":"passed"}]' THEN
      CASE WHEN batches @> '[{"outcome":"failed"}]' THEN '质检不合格' ELSE '待质检' END$gate$;
  IF strpos(src,gate)=0 THEN RAISE EXCEPTION 'Unexpected inspection rule in stage_sample_projection(biz_sample,text)'; END IF;
  EXECUTE replace(src,gate,'');
END $migration$;
