CREATE TABLE senche.wx_bridge_receipt (
  jti uuid PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX wx_bridge_receipt_expiry ON senche.wx_bridge_receipt(expires_at);
REVOKE ALL ON senche.wx_bridge_receipt FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.senche_mp_bridge_v1(workspace text, operation text, identity_hash text, union_hash text,
  phone_hash text, masked_phone text, access_hash text, refresh_hash text, jti uuid, issued_at bigint, expires_at bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $bridge$
DECLARE
  now_epoch bigint := floor(extract(epoch FROM clock_timestamp()));
BEGIN
  IF operation IS NULL OR operation NOT IN ('session','bind') OR jti IS NULL OR issued_at IS NULL OR expires_at IS NULL
     OR issued_at > now_epoch OR issued_at <= now_epoch - 60 OR expires_at <> issued_at + 60 THEN
    RAISE EXCEPTION 'UNAUTHORIZED';
  END IF;
  DELETE FROM wx_bridge_receipt r WHERE r.expires_at <= to_timestamp(now_epoch);
  INSERT INTO wx_bridge_receipt VALUES (jti,to_timestamp(expires_at)) ON CONFLICT DO NOTHING;
  IF NOT FOUND OR expires_at <= floor(extract(epoch FROM clock_timestamp())) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  BEGIN
    RETURN public.senche_mp_auth_v1(workspace,operation,identity_hash,union_hash,phone_hash,masked_phone,NULL,access_hash,refresh_hash);
  EXCEPTION WHEN raise_exception THEN
    -- Denied authentication also consumes a verified assertion. Unexpected database
    -- errors roll the transaction back so infrastructure failures remain retryable.
    IF SQLERRM IN ('TARGET','UNAUTHORIZED','PHONE_REQUIRED','ACCOUNT_DISABLED','ALLOWLIST_NOT_FOUND',
      'ALLOWLIST_EXPIRED','FORBIDDEN','IDENTITY_CONFLICT','INVALID_INPUT') THEN
      RETURN jsonb_build_object('bridgeDenied',SQLERRM);
    END IF;
    RAISE;
  END;
END
$bridge$;
REVOKE ALL ON FUNCTION public.senche_mp_bridge_v1(text,text,text,text,text,text,text,text,uuid,bigint,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.senche_mp_bridge_v1(text,text,text,text,text,text,text,text,uuid,bigint,bigint) TO service_role;
