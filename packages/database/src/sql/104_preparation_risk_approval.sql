SET LOCAL search_path=senche,pg_catalog,pg_temp;

ALTER FUNCTION stage_inbound_v1(text,text,jsonb) RENAME TO stage_inbound_before_risk_approval;
CREATE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE reply jsonb;
BEGIN
  -- Reuse the existing authorization, revision check and sample lock. An
  -- invalid conclusion rolls back the pending review in the same transaction.
  reply:=stage_inbound_before_risk_approval(uid,operation,input);
  IF operation='inbound.preparation.save' AND input->>'action'='review'
    AND input->>'kind'='risk' AND input->>'result'='passed'
    AND NOT EXISTS(SELECT FROM preparation_form p
      WHERE p.sample_id=input->>'sampleId' AND p.kind='risk'
        AND p.revision=(input->>'revision')::integer
        AND p.field_values->>'supplier_risk_free'='yes')
  THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  RETURN reply;
END $$;
REVOKE ALL ON FUNCTION stage_inbound_v1(text,text,jsonb) FROM PUBLIC;
