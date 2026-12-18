SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Compare route identity independently of the editable display label.
DO $migration$
DECLARE src text:=pg_get_functiondef('selection_check_publish()'::regprocedure);
BEGIN
  src:=replace(src,
    $$edges jsonb:=NEW.snapshot->'transitions'$$,
    $$edges jsonb:=(SELECT jsonb_agg(value-'label') FROM jsonb_array_elements(NEW.snapshot->'transitions'))$$);
  src:=replace(src,
    $$OR edges IS NULL$$,
    $$OR edges IS NULL OR EXISTS(
      SELECT FROM jsonb_array_elements(NEW.snapshot->'transitions') e
      WHERE e ? 'label' AND (jsonb_typeof(e->'label') IS DISTINCT FROM 'string' OR char_length(e->>'label')>128)
    )$$);
  src:=replace(src,
    $$SELECT value FROM jsonb_array_elements(seed->'transitions')$$,
    $$SELECT value-'label' FROM jsonb_array_elements(seed->'transitions')$$);
  src:=replace(src,
    $$SELECT FROM jsonb_array_elements(NEW.snapshot->'transitions') GROUP BY value HAVING count(*)>1$$,
    $$SELECT FROM jsonb_array_elements(NEW.snapshot->'transitions') GROUP BY value-'label' HAVING count(*)>1$$);
  IF src NOT LIKE $$%jsonb_agg(value-'label')%$$ OR src NOT LIKE $$%char_length(e->>'label')>128%$$
    OR src NOT LIKE $$%SELECT value-'label' FROM jsonb_array_elements(seed->'transitions')%$$
    OR src NOT LIKE $$%GROUP BY value-'label' HAVING%$$ THEN
    RAISE EXCEPTION 'Unexpected selection_check_publish definition';
  END IF;
  EXECUTE src;
END $migration$;
