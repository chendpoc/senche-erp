SET LOCAL search_path=senche,pg_catalog,pg_temp;

ALTER TABLE biz_receipt_inspection ADD COLUMN evidence_files jsonb NOT NULL DEFAULT '[]';

CREATE OR REPLACE FUNCTION stage_receipt_history(batch_id text) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('revision',revision,'outcome',outcome,'reason',reason,
    'recordedAt',recorded_at,'actorId',actor_id,'evidenceFiles',evidence_files) ORDER BY revision),'[]'::jsonb)
  FROM biz_receipt_inspection WHERE receipt_id=batch_id
$$;

ALTER FUNCTION stage_inbound_v1(text,text,jsonb) RENAME TO stage_inbound_review_v1;
CREATE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE files jsonb:=input->'evidenceFiles'; result jsonb;
BEGIN
  IF operation<>'inbound.inspect' OR files IS NULL THEN
    RETURN stage_inbound_review_v1(uid,operation,input);
  END IF;
  IF jsonb_typeof(files) IS DISTINCT FROM 'array' OR jsonb_array_length(files)>12 THEN
    RAISE EXCEPTION 'INVALID_ARGUMENT';
  END IF;
  result:=stage_inbound_review_v1(uid,operation,input-'evidenceFiles');
  IF EXISTS(SELECT FROM jsonb_array_elements_text(files) f(k) WHERE NOT EXISTS(
    SELECT FROM biz_material_upload u WHERE u.object_key=f.k AND u.status='ready' AND u.actor_id=uid
    AND (u.mime LIKE 'image/%' OR u.mime='application/pdf'))) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  UPDATE biz_receipt_inspection SET evidence_files=files WHERE receipt_id=result->>'id'
    AND revision=(SELECT max(revision) FROM biz_receipt_inspection WHERE receipt_id=result->>'id');
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION stage_inbound_v1(text,text,jsonb) FROM PUBLIC;
