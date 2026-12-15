ALTER FUNCTION stage_inbound_v1(text,text,jsonb) RENAME TO stage_inbound_legacy_v1;

CREATE FUNCTION stage_inbound_v1(uid text,operation text,input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE result jsonb;
BEGIN
  result:=stage_inbound_legacy_v1(uid,operation,input);
  IF operation='inbound.receipts' THEN
    RETURN result || jsonb_build_object('audit',jsonb_build_object(
      'quantity',result->'quantity','state',result->'state','note',coalesce(input->>'note','')));
  END IF;
  IF operation='inbound.confirm' THEN
    RETURN result || jsonb_build_object('audit',jsonb_build_object(
      'quantity',result->'quantity','state',result->'state','shelfId',input->>'shelfId'));
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION stage_inbound_v1(text,text,jsonb) FROM PUBLIC;
