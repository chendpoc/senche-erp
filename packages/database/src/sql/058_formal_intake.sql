SET LOCAL search_path=senche,pg_catalog,pg_temp;

ALTER FUNCTION stage_samples_legacy_v1(text,text,jsonb) RENAME TO stage_samples_before_formal_intake;
CREATE FUNCTION stage_samples_legacy_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  IF operation='samples.create' THEN
    IF nullif(btrim(input->>'name'),'') IS NULL OR nullif(input->>'categoryId','') IS NULL
      OR jsonb_typeof(input#>'{material,notes}') IS DISTINCT FROM 'string'
      OR nullif(btrim(input#>>'{material,notes}'),'') IS NULL
      OR jsonb_typeof(input#>'{material,productImages}') IS DISTINCT FROM 'array'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF jsonb_array_length(input#>'{material,productImages}')=0 THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    IF NOT (input->'material' ? 'quantity') THEN input:=jsonb_set(input,'{material,quantity}','1'); END IF;
  END IF;
  RETURN stage_samples_before_formal_intake(uid,operation,input);
END $$;
REVOKE ALL ON FUNCTION stage_samples_legacy_v1(text,text,jsonb) FROM PUBLIC;
