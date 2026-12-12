-- 1.0.7 #119: database workspace comes only from gateway_workspace.
-- Resolve the only database workspace from its authoritative singleton binding.
CREATE OR REPLACE FUNCTION senche.require_workspace_v1(workspace text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $guard$
BEGIN
  IF workspace IS NULL OR NOT EXISTS
    (SELECT 1 FROM gateway_workspace WHERE singleton AND workspace_id=workspace FOR SHARE)
  THEN RAISE EXCEPTION 'TARGET'; END IF;
END
$guard$;
REVOKE ALL ON FUNCTION senche.require_workspace_v1(text) FROM PUBLIC,anon,authenticated,service_role;

-- One authoritative session policy for every authentication flow.
CREATE OR REPLACE FUNCTION senche.session_policy_v1(
  OUT access_seconds integer,
  OUT refresh_seconds integer,
  OUT access_interval interval,
  OUT refresh_interval interval
) RETURNS record LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT 900, 604800, make_interval(secs=>900), make_interval(secs=>604800);
$$;
REVOKE ALL ON FUNCTION senche.session_policy_v1() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION senche.session_policy_v1() TO service_role;

CREATE OR REPLACE FUNCTION senche.stage_actor_v1(workspace text, access_hash text, client text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $actor$
DECLARE t sys_user_access_token%ROWTYPE; u sys_user%ROWTYPE; a sys_mp_allowlist%ROWTYPE; grants jsonb; wx text;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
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
  RETURN jsonb_build_object(
    'user',jsonb_build_object('id',u.id,'name',u.name,'dept_id',u.dept_id),
    'access',grants,
    'identity',wx,
    'expires_in',(SELECT access_seconds FROM senche.session_policy_v1()),
    'refresh_expires_in',(SELECT refresh_seconds FROM senche.session_policy_v1())
  );
END
$actor$;
REVOKE ALL ON FUNCTION senche.stage_actor_v1(text,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.senche_mp_auth_v1(
  workspace text, operation text, identity_hash text, union_hash text,
  phone_hash text, masked_phone text, previous_refresh_hash text,
  access_hash text, refresh_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, senche, pg_temp AS $body$
DECLARE
  identity_row sys_user_identity%ROWTYPE;
  allow_row sys_mp_allowlist%ROWTYPE;
  ticket sys_user_access_token%ROWTYPE;
  account sys_user%ROWTYPE;
  account_id text;
  candidates text[];
  roles text[];
  first_binding boolean;
  access_rows jsonb;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  IF operation IS NULL OR operation NOT IN ('session','bind','refresh') OR
    coalesce(identity_hash,'') !~ '^[0-9a-f]{64}$' OR
    coalesce(access_hash,'') !~ '^[0-9a-f]{64}$' OR coalesce(refresh_hash,'') !~ '^[0-9a-f]{64}$' OR
    (union_hash IS NOT NULL AND union_hash !~ '^[0-9a-f]{64}$')
  THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;

  IF operation='bind' THEN
    IF coalesce(phone_hash,'') !~ '^[0-9a-f]{64}$' OR coalesce(masked_phone,'') !~ '^[0-9]{3}[*]{4}[0-9]{4}$'
    THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('phone/' || phone_hash,0));
    PERFORM pg_advisory_xact_lock(hashtextextended('wx/' || identity_hash,0));
    SELECT * INTO allow_row FROM sys_mp_allowlist WHERE phone_hmac=phone_hash FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ALLOWLIST_NOT_FOUND'; END IF;
    IF NOT allow_row.active OR allow_row.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
    IF allow_row.valid_from>clock_timestamp() OR allow_row.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'ALLOWLIST_EXPIRED'; END IF;

    SELECT * INTO identity_row FROM sys_user_identity WHERE provider='wechat_openid_sha256' AND openid=identity_hash AND deleted_at IS NULL FOR UPDATE;
    SELECT id INTO account_id FROM sys_user WHERE phone_hmac=phone_hash FOR UPDATE;
    SELECT array_agg(DISTINCT candidate) INTO candidates FROM unnest(ARRAY[
      account_id,allow_row.bound_user_id,allow_row.reserved_user_id,identity_row.user_id
    ]) AS candidate WHERE candidate IS NOT NULL;
    IF cardinality(candidates)>1 THEN RAISE EXCEPTION 'IDENTITY_CONFLICT'; END IF;
    IF union_hash IS NOT NULL AND identity_row.unionid_digest IS NOT NULL AND union_hash<>identity_row.unionid_digest
    THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
    account_id := candidates[1];
    first_binding := allow_row.bound_user_id IS NULL AND allow_row.reserved_user_id IS NULL;
    SELECT array_agg(id) INTO roles FROM (
      SELECT r.id FROM sys_mp_allowlist_role l JOIN sys_role r ON r.id=l.role_id
      WHERE l.allowlist_id=allow_row.id AND l.deleted_at IS NULL AND r.deleted_at IS NULL FOR SHARE OF l,r
    ) assigned;
    IF account_id IS NULL THEN
      IF coalesce(cardinality(roles),0)=0 THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      account_id := 'user-' || gen_random_uuid()::text;
      INSERT INTO sys_user(id,name,dept_id,status,phone_hmac,phone_masked,service_fields)
      VALUES(account_id,coalesce(nullif(allow_row.preset_name,''),nullif(allow_row.service_fields->>'name',''),'仓库成员'),
        allow_row.dept_id,'active',phone_hash,masked_phone,jsonb_build_object(
        'proof',jsonb_build_object('identity',identity_hash,'verified',true),'attributes',jsonb_build_object('role',
         CASE WHEN roles && ARRAY['super_admin','warehouse_manager'] THEN 'admin'
              WHEN 'internal_buyer'=ANY(roles) THEN 'internalBuyer' ELSE 'buyer' END)));
    ELSE
      SELECT * INTO account FROM sys_user WHERE id=account_id FOR UPDATE;
      IF NOT FOUND OR account.status<>'active' OR account.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
      IF (account.phone_hmac IS NOT NULL AND account.phone_hmac<>phone_hash) OR EXISTS
        (SELECT 1 FROM sys_user_identity WHERE provider='wechat_openid_sha256' AND user_id=account_id AND deleted_at IS NULL AND openid<>identity_hash)
      THEN RAISE EXCEPTION 'IDENTITY_CONFLICT'; END IF;
      UPDATE sys_user SET phone_hmac=phone_hash,phone_masked=masked_phone,
        dept_id=CASE WHEN first_binding THEN coalesce(allow_row.dept_id,dept_id) ELSE dept_id END,
        service_fields=jsonb_set(service_fields,'{proof}',jsonb_build_object('identity',identity_hash,'verified',true)),
        version=version+1,updated_at=now() WHERE id=account_id;
    END IF;
    IF first_binding THEN
      INSERT INTO sys_user_role(id,user_id,role_id) SELECT gen_random_uuid()::text,account_id,role FROM unnest(roles) AS role
      ON CONFLICT(user_id,role_id) DO UPDATE SET deleted_at=NULL,version=sys_user_role.version+1 WHERE sys_user_role.deleted_at IS NOT NULL;
    END IF;
    INSERT INTO sys_user_identity(id,user_id,provider,openid,unionid_digest)
    VALUES('wx-sha256/'||identity_hash,account_id,'wechat_openid_sha256',identity_hash,union_hash)
    ON CONFLICT(provider,openid) DO UPDATE SET user_id=excluded.user_id,unionid_digest=coalesce(excluded.unionid_digest,sys_user_identity.unionid_digest),
      deleted_at=NULL,version=sys_user_identity.version+1,updated_at=now();
    UPDATE sys_mp_allowlist SET bound_user_id=account_id,reserved_user_id=NULL,version=version+1,updated_at=now() WHERE id=allow_row.id;
    IF allow_row.bound_user_id IS NULL OR identity_row.id IS NULL THEN
      INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES(gen_random_uuid()::text,account_id,'auth.mpBindPhone',allow_row.id,'{}');
    END IF;
  ELSIF operation='session' THEN
    SELECT * INTO identity_row FROM sys_user_identity WHERE provider='wechat_openid_sha256' AND openid=identity_hash AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PHONE_REQUIRED'; END IF;
    IF union_hash IS NOT NULL AND identity_row.unionid_digest IS NOT NULL AND union_hash<>identity_row.unionid_digest
    THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
    account_id := identity_row.user_id;
  ELSE
    SELECT * INTO ticket FROM sys_user_access_token WHERE refresh_digest=previous_refresh_hash AND client_scope='miniprogram'
      AND revoked_at IS NULL AND deleted_at IS NULL AND refresh_expires_at>clock_timestamp() FOR UPDATE;
    IF NOT FOUND OR ticket.identity_digest IS DISTINCT FROM identity_hash THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
    account_id := ticket.user_id;
  END IF;

  SELECT * INTO account FROM sys_user WHERE id=account_id FOR SHARE;
  IF NOT FOUND OR account.status<>'active' OR account.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
  IF operation='refresh' AND account.token_version IS DISTINCT FROM ticket.token_version THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF NOT EXISTS(SELECT 1 FROM sys_user_identity WHERE user_id=account_id AND provider='wechat_openid_sha256' AND openid=identity_hash AND deleted_at IS NULL FOR SHARE)
  THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF account.phone_hmac IS NULL THEN RAISE EXCEPTION 'PHONE_REQUIRED'; END IF;
  SELECT * INTO allow_row FROM sys_mp_allowlist WHERE phone_hmac=account.phone_hmac FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ALLOWLIST_NOT_FOUND'; END IF;
  IF NOT allow_row.active OR allow_row.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
  IF allow_row.valid_from>clock_timestamp() OR allow_row.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'ALLOWLIST_EXPIRED'; END IF;
  IF allow_row.bound_user_id IS DISTINCT FROM account_id OR account.service_fields#>'{proof,verified}' IS DISTINCT FROM 'true'::jsonb
     OR account.service_fields#>>'{proof,identity}' IS DISTINCT FROM identity_hash THEN RAISE EXCEPTION 'PHONE_REQUIRED'; END IF;

  SELECT jsonb_agg(to_jsonb(permitted) ORDER BY id,role_id) INTO access_rows FROM (
    SELECT m.id,m.name,m.type,m.parent_id,m.client_scope,r.id AS role_id FROM sys_user_role ur
    JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
    JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL AND m.client_scope IN ('both','miniprogram')
    WHERE ur.user_id=account_id AND ur.deleted_at IS NULL AND
      (m.id<>'sample:export:xlsx' OR account.service_fields#>'{attributes,sampleExport}'='true'::jsonb)
    FOR SHARE OF ur,r,rm,m
  ) permitted;
  IF access_rows IS NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  INSERT INTO sys_user_access_token(id,user_id,token_digest,refresh_digest,expires_at,refresh_expires_at,client_scope,token_version,identity_digest)
    VALUES(gen_random_uuid()::text,account_id,access_hash,refresh_hash,clock_timestamp()+(SELECT access_interval FROM senche.session_policy_v1()),
      clock_timestamp()+(SELECT refresh_interval FROM senche.session_policy_v1()),'miniprogram',account.token_version,identity_hash);
  IF operation='refresh' THEN
    UPDATE sys_user_access_token SET revoked_at=now(),version=version+1,updated_at=now() WHERE id=ticket.id;
  END IF;
  RETURN jsonb_build_object('user',jsonb_build_object('id',account.id,'name',account.name,'dept_id',account.dept_id),'access',access_rows,
  'expires_in',(SELECT access_seconds FROM senche.session_policy_v1()),
  'refresh_expires_in',(SELECT refresh_seconds FROM senche.session_policy_v1()));
END
$body$;
REVOKE ALL ON FUNCTION public.senche_mp_auth_v1(text,text,text,text,text,text,text,text,text) FROM PUBLIC;
DO $acl$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=api_role) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.senche_mp_auth_v1(text,text,text,text,text,text,text,text,text) FROM %I',api_role);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    GRANT EXECUTE ON FUNCTION public.senche_mp_auth_v1(text,text,text,text,text,text,text,text,text) TO service_role;
  END IF;
END
$acl$;

CREATE OR REPLACE FUNCTION public.senche_web_session_v1(
  workspace text, operation text, presented_hash text, identity_hash text, new_access_hash text, new_refresh_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $body$
DECLARE
  ticket sys_user_access_token%ROWTYPE;
  login_code sys_web_login_code%ROWTYPE;
  actor jsonb;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  IF operation IS NULL OR operation NOT IN ('issue','exchange','refresh','profile','logout') THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  IF coalesce(presented_hash,'') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF operation IN ('issue','exchange','refresh') AND coalesce(new_access_hash,'') !~ '^[0-9a-f]{64}$'
  THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  IF operation IN ('exchange','refresh') AND coalesce(new_refresh_hash,'') !~ '^[0-9a-f]{64}$'
  THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  IF operation='profile' THEN RETURN web_session_actor(workspace,presented_hash); END IF;
  IF operation='logout' THEN
    UPDATE sys_user_access_token SET revoked_at=now(),version=version+1,updated_at=now()
    WHERE client_scope='web' AND token_digest=presented_hash AND revoked_at IS NULL;
    RETURN '{}'::jsonb;
  END IF;
  IF operation='issue' THEN
    SELECT * INTO ticket FROM sys_user_access_token WHERE token_digest=presented_hash AND client_scope='miniprogram'
      AND revoked_at IS NULL AND deleted_at IS NULL AND expires_at>clock_timestamp() FOR SHARE;
    IF NOT FOUND OR ticket.identity_digest IS DISTINCT FROM identity_hash THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('web-login/'||ticket.user_id,0));
    PERFORM web_member_access(workspace,ticket.user_id,identity_hash,ticket.token_version);
    DELETE FROM sys_web_login_code WHERE user_id=ticket.user_id;
    UPDATE sys_user_access_token SET revoked_at=now(),version=version+1,updated_at=now()
    WHERE user_id=ticket.user_id AND client_scope='web' AND revoked_at IS NULL;
    INSERT INTO sys_web_login_code(digest,user_id,identity_digest,token_version,expires_at)
    VALUES(new_access_hash,ticket.user_id,identity_hash,ticket.token_version,clock_timestamp()+interval '60 seconds');
    RETURN '{}'::jsonb;
  ELSIF operation='exchange' THEN
    SELECT * INTO login_code FROM sys_web_login_code WHERE digest=presented_hash;
    IF NOT FOUND THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('web-login/'||login_code.user_id,0));
    DELETE FROM sys_web_login_code WHERE digest=presented_hash AND expires_at>clock_timestamp() RETURNING * INTO login_code;
    IF NOT FOUND THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
    ticket.user_id := login_code.user_id;
    ticket.identity_digest := login_code.identity_digest;
    ticket.token_version := login_code.token_version;
  ELSE
    SELECT * INTO ticket FROM sys_user_access_token WHERE refresh_digest=presented_hash AND client_scope='web';
    IF NOT FOUND THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('web-login/'||ticket.user_id,0));
    UPDATE sys_user_access_token SET revoked_at=now(),version=version+1,updated_at=now()
    WHERE refresh_digest=presented_hash AND client_scope='web' AND revoked_at IS NULL AND deleted_at IS NULL
      AND refresh_expires_at>clock_timestamp() RETURNING * INTO ticket;
    IF NOT FOUND THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  END IF;
  actor := web_member_access(workspace,ticket.user_id,ticket.identity_digest,ticket.token_version);
  INSERT INTO sys_user_access_token(id,user_id,token_digest,refresh_digest,expires_at,refresh_expires_at,client_scope,token_version,identity_digest)
  VALUES(gen_random_uuid()::text,ticket.user_id,new_access_hash,new_refresh_hash,clock_timestamp()+(SELECT access_interval FROM senche.session_policy_v1()),
    clock_timestamp()+(SELECT refresh_interval FROM senche.session_policy_v1()),'web',ticket.token_version,ticket.identity_digest);
  RETURN actor;
END
$body$;
REVOKE ALL ON FUNCTION public.senche_web_session_v1(text,text,text,text,text,text) FROM PUBLIC;
DO $acl$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=api_role) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.senche_web_session_v1(text,text,text,text,text,text) FROM %I',api_role);
      EXECUTE format('REVOKE ALL ON FUNCTION senche.web_member_access(text,text,text,integer), senche.web_session_actor(text,text) FROM %I',api_role);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    GRANT EXECUTE ON FUNCTION public.senche_web_session_v1(text,text,text,text,text,text) TO service_role;
  END IF;
END
$acl$;

CREATE OR REPLACE FUNCTION public.senche_stage_auth_v1(workspace text, operation text, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $auth$
DECLARE u sys_user%ROWTYPE; t sys_user_access_token%ROWTYPE; wx text; digest_value text; actor jsonb;
  token_hash text:=input->>'access'; refresh_hash text:=input->>'refresh'; client text:=input->>'client';
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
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
    VALUES(gen_random_uuid()::text,u.id,token_hash,refresh_hash,clock_timestamp()+(SELECT access_interval FROM senche.session_policy_v1()),
      clock_timestamp()+(SELECT refresh_interval FROM senche.session_policy_v1()),client,u.token_version,wx);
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

-- Shared Web membership uses the same workspace guard.
CREATE OR REPLACE FUNCTION senche.web_member_access(workspace text, account_id text, wx_hash text, expected_version integer)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $body$
DECLARE
  member sys_user%ROWTYPE;
  admission sys_mp_allowlist%ROWTYPE;
  permitted jsonb;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  SELECT * INTO member FROM sys_user WHERE id=account_id FOR SHARE;
  IF NOT FOUND OR member.status<>'active' OR member.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
  IF expected_version IS DISTINCT FROM member.token_version OR coalesce(wx_hash,'') !~ '^[0-9a-f]{64}$' OR NOT EXISTS
    (SELECT 1 FROM sys_user_identity WHERE user_id=account_id AND provider='wechat_openid_sha256'
       AND openid=wx_hash AND deleted_at IS NULL FOR SHARE)
  THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT * INTO admission FROM sys_mp_allowlist WHERE phone_hmac=member.phone_hmac FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ALLOWLIST_NOT_FOUND'; END IF;
  IF NOT admission.active OR admission.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
  IF admission.valid_from>clock_timestamp() OR admission.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'ALLOWLIST_EXPIRED'; END IF;
  IF admission.bound_user_id IS DISTINCT FROM account_id OR member.service_fields#>'{proof,verified}' IS DISTINCT FROM 'true'::jsonb
     OR member.service_fields#>>'{proof,identity}' IS DISTINCT FROM wx_hash THEN RAISE EXCEPTION 'PHONE_REQUIRED'; END IF;
  SELECT jsonb_agg(to_jsonb(grant_row) ORDER BY id,role_id) INTO permitted FROM (
    SELECT m.id,m.name,m.type,m.parent_id,m.client_scope,r.id AS role_id,r.data_scope
    FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
    JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL AND m.client_scope IN ('both','web')
    WHERE ur.user_id=account_id AND ur.deleted_at IS NULL AND
      (m.id<>'sample:export:xlsx' OR member.service_fields#>'{attributes,sampleExport}'='true'::jsonb)
    FOR SHARE OF ur,r,rm,m
  ) grant_row;
  IF NOT coalesce(permitted @> '[{"id":"mp:allowlist:manage"}]'::jsonb,false) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  RETURN jsonb_build_object('user', jsonb_build_object('id',member.id,'name',member.name,'dept_id',member.dept_id),'access',permitted,
  'expires_in',(SELECT access_seconds FROM senche.session_policy_v1()),
  'refresh_expires_in',(SELECT refresh_seconds FROM senche.session_policy_v1()));
END
$body$;
REVOKE ALL ON FUNCTION senche.web_member_access(text,text,text,integer) FROM PUBLIC;

-- Shared MP projection uses the same workspace guard.
CREATE OR REPLACE FUNCTION senche.project_mp_warehouse(workspace text, identity_hash text, access_hash text, sample_id_filter text, scope_permission text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $body$
DECLARE
  member sys_user%rowtype;
  admission sys_mp_allowlist%rowtype;
  ticket sys_user_access_token%rowtype;
  access_rows jsonb;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  IF coalesce(identity_hash,'') !~ '^[0-9a-f]{64}$' OR coalesce(access_hash,'') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT * INTO ticket FROM sys_user_access_token WHERE token_digest=access_hash AND client_scope='miniprogram'
    AND identity_digest=identity_hash AND revoked_at IS NULL AND deleted_at IS NULL AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT * INTO member FROM sys_user WHERE id=ticket.user_id AND status='active' AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
  IF member.token_version<>ticket.token_version OR NOT EXISTS(SELECT 1 FROM sys_user_identity WHERE user_id=member.id AND
    provider='wechat_openid_sha256' AND openid=identity_hash AND deleted_at IS NULL) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF member.phone_hmac IS NULL THEN RAISE EXCEPTION 'PHONE_REQUIRED'; END IF;
  SELECT * INTO admission FROM sys_mp_allowlist WHERE phone_hmac=member.phone_hmac;
  IF NOT FOUND THEN RAISE EXCEPTION 'ALLOWLIST_NOT_FOUND'; END IF;
  IF NOT admission.active OR admission.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
  IF admission.valid_from>clock_timestamp() OR admission.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'ALLOWLIST_EXPIRED'; END IF;
  IF admission.bound_user_id IS DISTINCT FROM member.id OR member.service_fields#>'{proof,verified}' IS DISTINCT FROM 'true'::jsonb
     OR member.service_fields#>>'{proof,identity}' IS DISTINCT FROM identity_hash THEN RAISE EXCEPTION 'PHONE_REQUIRED'; END IF;

  SELECT jsonb_agg(to_jsonb(e) ORDER BY id,role_id) INTO access_rows FROM (
    SELECT m.id,m.name,m.type,m.parent_id,m.client_scope,r.id AS role_id,r.data_scope
    FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL JOIN sys_menu m ON m.id=rm.menu_id
    AND m.deleted_at IS NULL AND m.client_scope IN ('both','miniprogram')
    WHERE ur.user_id=member.id AND ur.deleted_at IS NULL AND (m.id<>'sample:export:xlsx' OR member.service_fields#>'{attributes,sampleExport}'='true'::jsonb)
  ) e;
  RETURN project_warehouse_read(member,access_rows,identity_hash,sample_id_filter,scope_permission);
END
$body$;

REVOKE ALL ON FUNCTION senche.project_mp_warehouse(text,text,text,text,text) FROM PUBLIC, anon, authenticated, service_role;

-- Readiness derives from the same singleton binding.
CREATE OR REPLACE FUNCTION public.senche_stage_one_ready_v1(workspace text,required jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT jsonb_build_object('ready',EXISTS (SELECT 1 FROM gateway_workspace WHERE singleton AND workspace_id=workspace)
    AND jsonb_typeof(required)='array' AND jsonb_array_length(required) BETWEEN 1 AND 256
    AND NOT EXISTS (
      SELECT FROM jsonb_array_elements(required) want
      WHERE NOT EXISTS (SELECT FROM schema_migration m WHERE m.name=want->>0 AND m.checksum=want->>1))
    AND NOT EXISTS (
      SELECT FROM unnest(ARRAY['public.senche_allowlist_command_v1(text,text,text,jsonb,text,text)',
         'public.senche_stage_auth_v1(text,text,jsonb)',
         'public.senche_stage_rbac_v1(text,text,text,text,jsonb,text,text)',
         'public.senche_mp_bridge_v1(text,text,text,text,text,text,text,text,uuid,bigint,bigint)',
         'public.senche_mp_auth_v1(text,text,text,text,text,text,text,text,text)',
         'public.senche_web_session_v1(text,text,text,text,text,text)']) rpc(signature)
      WHERE NOT coalesce(has_function_privilege('service_role',to_regprocedure(signature),'EXECUTE'),false)));
$$;
REVOKE ALL ON FUNCTION public.senche_stage_one_ready_v1(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_stage_one_ready_v1(text,jsonb) TO service_role;
