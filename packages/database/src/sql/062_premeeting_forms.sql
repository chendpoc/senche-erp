SET LOCAL search_path=senche,pg_catalog,pg_temp;
CREATE TABLE biz_premeeting_submission (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  sample_id text NOT NULL REFERENCES biz_sample,
  actor_id text NOT NULL REFERENCES sys_user,
  kind text NOT NULL CHECK(kind IN ('risk','quote')),
  fields jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER FUNCTION stage_inbound_v1(text,text,jsonb) RENAME TO stage_inbound_inspection_v1;
CREATE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE s biz_sample; manager boolean; fields jsonb:=input->'fields'; kind text:=input->>'kind'; result jsonb;
BEGIN
  IF operation NOT IN ('inbound.premeeting.list','inbound.premeeting.submit') THEN
    RETURN stage_inbound_inspection_v1(uid,operation,input);
  END IF;
  SELECT * INTO s FROM biz_sample x WHERE x.id=input->>'sampleId' AND stage_sample_visible(uid,x,'sample:list:view');
  IF NOT FOUND OR stage_sample_blind(uid) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  manager:=stage_sample_visible(uid,s,'warehouse:supplier:manage') AND EXISTS(
    SELECT FROM sys_user_role WHERE user_id=uid AND deleted_at IS NULL AND role_id IN ('super_admin','warehouse_manager'));
  IF NOT manager AND NOT EXISTS(SELECT FROM sys_user_role WHERE user_id=uid AND deleted_at IS NULL AND role_id='internal_buyer')
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF operation='inbound.premeeting.list' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC,r.id),'[]') INTO result
      FROM biz_premeeting_submission r WHERE r.sample_id=s.id AND (manager OR r.actor_id=uid OR r.kind='quote');
    RETURN jsonb_build_object('rows',result);
  END IF;
  IF s.archived_at IS NOT NULL OR NOT stage_sample_visible(uid,s,'sample:record:update') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF jsonb_typeof(fields) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  IF kind='risk' THEN
    IF fields-ARRAY['qualified','risk','missing','details']<>'{}' OR jsonb_typeof(fields->'qualified') IS DISTINCT FROM 'boolean'
      OR jsonb_typeof(fields->'risk') IS DISTINCT FROM 'boolean'
      OR (fields->'qualified'='false' AND (jsonb_typeof(fields->'missing') IS DISTINCT FROM 'string' OR btrim(fields->>'missing')=''))
      OR (fields->'risk'='true' AND (jsonb_typeof(fields->'details') IS DISTINCT FROM 'string' OR btrim(fields->>'details')=''))
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  ELSIF kind='quote' THEN
    fields:=jsonb_build_object('currency','CNY')||fields;
    IF fields-ARRAY['party','unitPrice','unit','taxIncluded','currency','marketPrice']<>'{}'
      OR EXISTS(SELECT FROM unnest(ARRAY['party','unit','currency']) k WHERE jsonb_typeof(fields->k) IS DISTINCT FROM 'string' OR btrim(fields->>k)='')
      OR jsonb_typeof(fields->'unitPrice') IS DISTINCT FROM 'number' OR (fields->>'unitPrice')::numeric<0
      OR jsonb_typeof(fields->'taxIncluded') IS DISTINCT FROM 'boolean' OR (fields?'marketPrice' AND
        (jsonb_typeof(fields->'marketPrice') IS DISTINCT FROM 'number' OR (fields->>'marketPrice')::numeric<0))
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  ELSE RAISE EXCEPTION 'INVALID_ARGUMENT';
  END IF;
  INSERT INTO biz_premeeting_submission AS saved(sample_id,actor_id,kind,fields) VALUES(s.id,uid,kind,fields)
    RETURNING jsonb_build_object('id',id,'sampleId',sample_id,'kind',saved.kind) INTO result;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION stage_inbound_v1(text,text,jsonb) FROM PUBLIC;
