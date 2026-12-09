-- Internal authorization for the dedicated shared workspace. Call in the same
-- transaction as each protected operation so revocation serializes with writes.
CREATE FUNCTION senche.web_member_access(workspace text, account_id text, wx_hash text, expected_version integer)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $body$
DECLARE
  member sys_user%ROWTYPE;
  admission sys_mp_allowlist%ROWTYPE;
  permitted jsonb;
BEGIN
  IF workspace IS DISTINCT FROM '65bfcd63b4754c74' OR NOT EXISTS
    (SELECT 1 FROM gateway_workspace WHERE singleton AND workspace_id=workspace FOR SHARE)
  THEN RAISE EXCEPTION 'TARGET'; END IF;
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
  RETURN jsonb_build_object('user', jsonb_build_object('id',member.id,'name',member.name,'dept_id',member.dept_id),'access',permitted);
END
$body$;
REVOKE ALL ON FUNCTION senche.web_member_access(text,text,text,integer) FROM PUBLIC;

CREATE FUNCTION senche.web_session_actor(workspace text, access_hash text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $body$
DECLARE ticket sys_user_access_token%ROWTYPE;
BEGIN
  SELECT * INTO ticket FROM sys_user_access_token WHERE token_digest=access_hash AND client_scope='web'
    AND revoked_at IS NULL AND deleted_at IS NULL AND expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  RETURN web_member_access(workspace,ticket.user_id,ticket.identity_digest,ticket.token_version);
END
$body$;
REVOKE ALL ON FUNCTION senche.web_session_actor(text,text) FROM PUBLIC;

CREATE FUNCTION public.senche_web_session_v1(
  workspace text, operation text, presented_hash text, identity_hash text, new_access_hash text, new_refresh_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $body$
DECLARE
  ticket sys_user_access_token%ROWTYPE;
  login_code sys_web_login_code%ROWTYPE;
  actor jsonb;
BEGIN
  IF workspace IS DISTINCT FROM '65bfcd63b4754c74' OR NOT EXISTS
    (SELECT 1 FROM gateway_workspace WHERE singleton AND workspace_id=workspace FOR SHARE)
  THEN RAISE EXCEPTION 'TARGET'; END IF;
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
  VALUES(gen_random_uuid()::text,ticket.user_id,new_access_hash,new_refresh_hash,clock_timestamp()+interval '15 minutes',
    clock_timestamp()+interval '7 days','web',ticket.token_version,ticket.identity_digest);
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
