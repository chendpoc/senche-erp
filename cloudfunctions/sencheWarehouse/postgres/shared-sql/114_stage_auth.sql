-- All callers are scoped service functions. The gateway never accepts a client-selected account id as an identity.
CREATE FUNCTION senche.stage_actor_v1(workspace text, access_hash text, client text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $actor$
DECLARE t sys_user_access_token%ROWTYPE; u sys_user%ROWTYPE; a sys_mp_allowlist%ROWTYPE; grants jsonb; wx text;
BEGIN
  IF workspace IS DISTINCT FROM '65bfcd63b4754c74' OR NOT EXISTS
    (SELECT FROM gateway_workspace WHERE singleton AND workspace_id=workspace FOR SHARE) THEN RAISE EXCEPTION 'TARGET'; END IF;
  SELECT * INTO t FROM sys_user_access_token WHERE token_digest=access_hash AND client_scope=client
    AND revoked_at IS NULL AND deleted_at IS NULL AND expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
  SELECT * INTO u FROM sys_user WHERE id=t.user_id AND status='active' AND deleted_at IS NULL AND token_version=t.token_version FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
  SELECT openid INTO wx FROM sys_user_identity WHERE user_id=u.id AND provider='wechat_openid_sha256' AND deleted_at IS NULL FOR SHARE;
  IF client='miniprogram' OR wx IS NOT NULL OR t.identity_digest IS NOT NULL THEN
    IF wx IS NULL OR wx IS DISTINCT FROM t.identity_digest THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
    SELECT * INTO a FROM sys_mp_allowlist WHERE phone_hmac=u.phone_hmac AND bound_user_id=u.id AND active AND deleted_at IS NULL
      AND (valid_from IS NULL OR valid_from<=clock_timestamp()) AND (expires_at IS NULL OR expires_at>clock_timestamp()) FOR SHARE;
    IF NOT FOUND OR (client='miniprogram' AND (u.service_fields#>>'{proof,identity}' IS DISTINCT FROM wx OR
      u.service_fields#>'{proof,verified}' IS DISTINCT FROM 'true'::jsonb)) THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
  END IF;
  SELECT jsonb_agg(to_jsonb(g) ORDER BY id,role_id) INTO grants FROM (
    SELECT m.id,m.name,m.type,m.parent_id,m.client_scope,r.id AS role_id,r.data_scope
    FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
    JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL AND m.client_scope IN ('both',client)
    WHERE ur.user_id=u.id AND ur.deleted_at IS NULL AND
      (m.id<>'sample:export:xlsx' OR u.service_fields#>'{attributes,sampleExport}'='true'::jsonb)
    FOR SHARE OF ur,r,rm,m) g;
  IF grants IS NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  RETURN jsonb_build_object('user',jsonb_build_object('id',u.id,'name',u.name,'dept_id',u.dept_id),'access',grants,'identity',wx);
END
$actor$;
REVOKE ALL ON FUNCTION senche.stage_actor_v1(text,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION senche.stage_budget_v1(k text, maximum integer, seconds integer)
RETURNS boolean LANGUAGE sql SET search_path=pg_catalog,senche,pg_temp AS $budget$
  INSERT INTO sys_login_rate(bucket,attempts,resets_at) VALUES(k,1,clock_timestamp()+make_interval(secs=>seconds))
  ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN sys_login_rate.resets_at<=clock_timestamp() THEN 1 ELSE sys_login_rate.attempts+1 END,
  resets_at=CASE WHEN sys_login_rate.resets_at<=clock_timestamp() THEN EXCLUDED.resets_at ELSE sys_login_rate.resets_at END
  RETURNING attempts<=maximum;
$budget$;
REVOKE ALL ON FUNCTION senche.stage_budget_v1(text,integer,integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.senche_stage_auth_v1(workspace text, operation text, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $auth$
DECLARE u sys_user%ROWTYPE; t sys_user_access_token%ROWTYPE; wx text; digest_value text; actor jsonb;
  token_hash text:=input->>'access'; refresh_hash text:=input->>'refresh'; client text:=input->>'client';
BEGIN
  IF workspace IS DISTINCT FROM '65bfcd63b4754c74' OR NOT EXISTS (SELECT FROM gateway_workspace WHERE singleton AND workspace_id=workspace FOR SHARE)
    THEN RAISE EXCEPTION 'TARGET'; END IF;
  PERFORM pg_advisory_xact_lock_shared(78401103);
  IF operation='profile' THEN RETURN stage_actor_v1(workspace,token_hash,client); END IF;
  IF operation='issue' THEN
    actor:=stage_actor_v1(workspace,token_hash,'miniprogram');
    RETURN public.senche_web_session_v1(workspace,'issue',token_hash,actor->>'identity',input->>'code',NULL);
  END IF;
  IF operation IN ('captcha','prepare') THEN
    IF coalesce(input->>'source','') !~ '^[a-f0-9]{64}$' OR coalesce(input->>'answer','') !~ '^[a-f0-9]{64}$'
      THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
    DELETE FROM sys_login_challenge WHERE expires_at<=clock_timestamp();
    DELETE FROM sys_login_rate WHERE resets_at<=clock_timestamp()-interval '1 hour';
    IF operation='captcha' THEN
      IF NOT stage_budget_v1('cap/'||(input->>'source'),60,300) THEN RETURN '{"denied":"RATE_LIMIT"}'; END IF;
      INSERT INTO sys_login_challenge(id,answer_digest,source_digest,expires_at)
        VALUES(input->>'id',input->>'answer',input->>'source',clock_timestamp()+interval '2 minutes');
      RETURN '{}';
    END IF;
    IF NOT stage_budget_v1('src/'||(input->>'source'),80,900) THEN RETURN '{"denied":"RATE_LIMIT"}'; END IF;
    DELETE FROM sys_login_challenge WHERE id=input->>'id' AND source_digest=input->>'source'
      AND expires_at>clock_timestamp() RETURNING answer_digest INTO digest_value;
    IF NOT FOUND OR digest_value IS DISTINCT FROM input->>'answer' THEN RETURN '{"denied":"INVALID_CAPTCHA"}'; END IF;
    IF NOT stage_budget_v1('usr/'||(input->>'accountBucket'),10,900) THEN RETURN '{"denied":"RATE_LIMIT"}'; END IF;
    SELECT * INTO u FROM sys_user WHERE deleted_at IS NULL AND (CASE WHEN input->>'phone' IS NULL
      THEN username=input->>'name' ELSE phone_hmac=input->>'phone' END);
    RETURN jsonb_build_object('uid',u.id,'hash',u.password_hash,'version',u.token_version);
  END IF;
  IF operation='logout' THEN
    UPDATE sys_user_access_token SET revoked_at=clock_timestamp(),version=version+1 WHERE token_digest=token_hash AND client_scope=client AND revoked_at IS NULL;
    RETURN '{}';
  END IF;
  IF coalesce(token_hash,'') !~ '^[a-f0-9]{64}$' OR coalesce(refresh_hash,'') !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  IF operation='password' THEN
    SELECT * INTO u FROM sys_user WHERE id=input->>'uid' AND password_hash=input->>'hash' AND status='active'
      AND deleted_at IS NULL AND token_version=(input->>'version')::integer FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
    SELECT openid INTO wx FROM sys_user_identity WHERE user_id=u.id AND provider='wechat_openid_sha256' AND deleted_at IS NULL;
    client:='web';
  ELSIF operation='refresh' THEN
    UPDATE sys_user_access_token SET revoked_at=clock_timestamp(),version=version+1 WHERE refresh_digest=input->>'previous' AND client_scope=client
      AND revoked_at IS NULL AND deleted_at IS NULL AND refresh_expires_at>clock_timestamp() RETURNING * INTO t;
    IF NOT FOUND THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
    SELECT * INTO u FROM sys_user WHERE id=t.user_id AND token_version=t.token_version AND status='active' AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
    wx:=t.identity_digest;
  ELSE RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  INSERT INTO sys_user_access_token(id,user_id,token_digest,refresh_digest,expires_at,refresh_expires_at,client_scope,token_version,identity_digest)
    VALUES(gen_random_uuid()::text,u.id,token_hash,refresh_hash,clock_timestamp()+interval '15 minutes',clock_timestamp()+interval '7 days',client,u.token_version,wx);
  RETURN stage_actor_v1(workspace,token_hash,client);
END
$auth$;
REVOKE ALL ON FUNCTION public.senche_stage_auth_v1(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_stage_auth_v1(text,text,jsonb) TO service_role;

-- Eliminate platform-specific default EXECUTE grants on authentication routines.
DO $acl$
DECLARE item record;
BEGIN
  FOR item IN SELECT p.oid::regprocedure AS fn,r.rolname
    FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a JOIN pg_roles r ON r.oid=a.grantee
    WHERE p.oid IN ('senche.stage_actor_v1(text,text,text)'::regprocedure,
      'senche.stage_budget_v1(text,integer,integer)'::regprocedure,
      'public.senche_stage_auth_v1(text,text,jsonb)'::regprocedure)
      AND a.grantee<>p.proowner AND (p.pronamespace='senche'::regnamespace OR r.rolname<>'service_role')
  LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',item.fn,item.rolname); END LOOP;
END
$acl$;
