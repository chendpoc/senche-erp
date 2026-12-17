SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- The UUID is assigned at receipt registration and never changes with stock or shelf.
ALTER FUNCTION stage_qrcode_v1(text,jsonb) RENAME TO stage_qrcode_before_receipts;
CREATE FUNCTION stage_qrcode_v1(uid text,input jsonb) RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  scan text:=btrim(input->>'code');
  b biz_receipt_batch;
  sample_code text;
  reply jsonb;
BEGIN
  IF scan IS NULL OR scan NOT LIKE 'senche://receipt/%' THEN
    RETURN stage_qrcode_before_receipts(uid,input);
  END IF;
  IF coalesce(input->>'mode','normal')<>'normal' THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT * INTO b FROM biz_receipt_batch WHERE id=substr(scan,length('senche://receipt/')+1)
    AND sample_id IS NOT NULL AND state<>'voided';
  IF NOT FOUND THEN RAISE EXCEPTION 'QR_NOT_FOUND'; END IF;
  SELECT code INTO sample_code FROM biz_sample WHERE id=b.sample_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'QR_NOT_FOUND'; END IF;
  reply:=stage_qrcode_before_receipts(uid,jsonb_set(input,'{code}',to_jsonb(sample_code)));
  IF reply->>'available'='false' THEN RETURN reply; END IF;
  IF reply#>>'{sample,id}' IS DISTINCT FROM b.sample_id THEN RAISE EXCEPTION 'QR_NOT_FOUND'; END IF;
  RETURN reply||jsonb_build_object('kind','receipt','receiptBatchId',b.id,'quantity',b.quantity,'receivedAt',b.received_at);
END $$;
REVOKE ALL ON FUNCTION stage_qrcode_v1(text,jsonb) FROM PUBLIC,anon,authenticated;

-- Mint the existing SQ1 token at filing. Confirmation reuses the same fragment.
ALTER FUNCTION stage_samples_legacy_v1(text,text,jsonb) RENAME TO stage_samples_before_intake_qr;
CREATE FUNCTION stage_samples_legacy_v1(uid text,operation text,input jsonb) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE reply jsonb; token text;
BEGIN
  reply:=stage_samples_before_intake_qr(uid,operation,input);
  IF operation='samples.create' THEN
    INSERT INTO gateway_warehouse_fragment(path,entry,body)
      VALUES('["root","sampleQrTokens"]','','{"kind":"map"}') ON CONFLICT DO NOTHING;
    INSERT INTO gateway_warehouse_fragment(path,entry,body)
      VALUES('["root","sampleQrTokens"]','/'||(reply->>'id'),to_jsonb(replace(gen_random_uuid()::text,'-','')))
      ON CONFLICT(path,entry) DO UPDATE SET body=gateway_warehouse_fragment.body
      RETURNING body#>>'{}' INTO token;
    UPDATE biz_sample SET qr_code='SENCHE:SQ1:'||token WHERE id=reply->>'id';
    reply:=reply||jsonb_build_object('qrCode','SENCHE:SQ1:'||token);
  END IF;
  RETURN reply;
END $$;
REVOKE ALL ON FUNCTION stage_samples_legacy_v1(text,text,jsonb) FROM PUBLIC,anon,authenticated;
