-- 1.0.7 #119: prerequisites required by the existing 029 ACL on a fresh database.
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

CREATE OR REPLACE FUNCTION senche.web_session_actor(workspace text, access_hash text)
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

CREATE OR REPLACE FUNCTION senche.stage_budget_v1(k text, maximum integer, seconds integer)
RETURNS boolean LANGUAGE sql SET search_path=pg_catalog,senche,pg_temp AS $budget$
  INSERT INTO sys_login_rate(bucket,attempts,resets_at) VALUES(k,1,clock_timestamp()+make_interval(secs=>seconds))
  ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN sys_login_rate.resets_at<=clock_timestamp() THEN 1 ELSE sys_login_rate.attempts+1 END,
  resets_at=CASE WHEN sys_login_rate.resets_at<=clock_timestamp() THEN EXCLUDED.resets_at ELSE sys_login_rate.resets_at END
  RETURNING attempts<=maximum;
$budget$;
REVOKE ALL ON FUNCTION senche.stage_budget_v1(text,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
