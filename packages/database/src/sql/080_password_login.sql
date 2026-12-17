-- Reserve before scrypt so concurrent requests cannot all pass the same limit.
-- Existing servers can continue to use the previous challenge RPC during rollout.
CREATE FUNCTION senche.password_attempt_v1(input jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  u sys_user%ROWTYPE;
  k text;
  r sys_login_rate%ROWTYPE;
  delay_seconds integer;
  remaining integer;
BEGIN
  DELETE FROM sys_login_rate WHERE resets_at<clock_timestamp()-interval '1 hour';
  DELETE FROM sys_web_login_code WHERE expires_at<=now();
  IF NOT stage_budget_v1('src/'||(input->>'source'),80,900) THEN
    SELECT ceil(extract(epoch FROM resets_at-clock_timestamp())) INTO remaining
      FROM sys_login_rate WHERE bucket='src/'||(input->>'source');
    RETURN jsonb_build_object('retry',greatest(1,remaining));
  END IF;
  SELECT id,password_hash,token_version INTO u.id,u.password_hash,u.token_version
    FROM sys_user WHERE deleted_at IS NULL AND
      CASE WHEN input->>'phone' IS NULL THEN username=input->>'name' ELSE phone_hmac=input->>'phone' END
    FOR SHARE;
  k:='pwd/'||coalesce(u.id,'unknown/'||(input->>'accountBucket'));
  INSERT INTO sys_login_rate(bucket,attempts,resets_at) VALUES(k,0,clock_timestamp())
    ON CONFLICT(bucket) DO NOTHING;
  SELECT * INTO STRICT r FROM sys_login_rate WHERE bucket=k FOR UPDATE;
  IF r.resets_at<=clock_timestamp() THEN r.attempts:=0; END IF;
  delay_seconds:=CASE WHEN r.attempts<3 THEN 0 WHEN r.attempts=3 THEN 2 WHEN r.attempts=4 THEN 5
    WHEN r.attempts=5 THEN 30 WHEN r.attempts=6 THEN 60 WHEN r.attempts=7 THEN 120 ELSE 300 END;
  remaining:=ceil(extract(epoch FROM r.resets_at-interval '15 minutes'-clock_timestamp())+delay_seconds);
  IF remaining>0 THEN RETURN jsonb_build_object('retry',remaining); END IF;
  UPDATE sys_login_rate SET attempts=r.attempts+1,resets_at=clock_timestamp()+interval '15 minutes' WHERE bucket=k;
  RETURN jsonb_build_object('uid',u.id,'hash',u.password_hash,'version',u.token_version);
END $$;
REVOKE ALL ON FUNCTION senche.password_attempt_v1(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.senche_password_login_v1(workspace text,operation text,input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE actor jsonb;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  IF operation='prepare' THEN RETURN senche.password_attempt_v1(input); END IF;
  IF operation<>'password' OR operation IS NULL THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  actor:=public.senche_stage_auth_v1(workspace,'password',input);
  UPDATE sys_login_rate SET attempts=0,resets_at=now() WHERE bucket='pwd/'||(input->>'uid');
  RETURN actor;
END $$;
REVOKE ALL ON FUNCTION public.senche_password_login_v1(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_password_login_v1(text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
