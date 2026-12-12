SET search_path TO senche,pg_catalog;

ALTER TABLE sys_user_identity ADD COLUMN IF NOT EXISTS appid text;
CREATE UNIQUE INDEX IF NOT EXISTS sys_wechat_app_openid ON sys_user_identity (appid,openid)
  WHERE provider='wechat_openid_sha256' AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS sys_user_invite (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES sys_user,
  code_digest text NOT NULL UNIQUE CHECK (code_digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  created_by text NOT NULL REFERENCES sys_user,
  redeemed_at timestamptz,
  redeemed_identity_digest text CHECK (redeemed_identity_digest IS NULL OR redeemed_identity_digest ~ '^[0-9a-f]{64}$'),
  revoked_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK (redeemed_at IS NULL OR revoked_at IS NULL),
  CHECK (redeemed_at IS NULL OR redeemed_identity_digest IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS sys_user_invite_user ON sys_user_invite (user_id,created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS sys_user_invite_expiry ON sys_user_invite (expires_at) WHERE redeemed_at IS NULL AND revoked_at IS NULL AND deleted_at IS NULL;

CREATE FUNCTION senche.invitation_admin_v1(workspace text, actor_id text, operation text, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $admin$
DECLARE
  target sys_user%ROWTYPE;
  invite sys_user_invite%ROWTYPE;
  expiry timestamptz;
  rows jsonb;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  IF operation IS NULL OR operation NOT IN ('create','list','revoke','unbind') THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  IF actor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM sys_user u
    JOIN sys_user_role ur ON ur.user_id=u.id AND ur.deleted_at IS NULL
    JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
    JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL
    WHERE u.id=actor_id AND u.status='active' AND u.deleted_at IS NULL
      AND m.id='sys:user:manage' AND m.client_scope IN ('web','both')
  ) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;

  IF operation='create' THEN
    IF coalesce(input->>'id','') !~ '^[A-Za-z0-9_.:/-]{1,128}$' OR
      coalesce(input->>'code_digest','') !~ '^[0-9a-f]{64}$' OR coalesce(input->>'user_id','')=''
    THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
    SELECT * INTO target FROM sys_user WHERE id=input->>'user_id' AND status='active' AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
    expiry:=coalesce(input->>'expires_at',(clock_timestamp()+interval '7 days')::text)::timestamptz;
    IF expiry<=clock_timestamp() OR expiry>clock_timestamp()+interval '30 days' THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
    INSERT INTO sys_user_invite(id,user_id,code_digest,expires_at,created_by)
      VALUES(input->>'id',target.id,input->>'code_digest',expiry,actor_id) RETURNING * INTO invite;
    INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
      VALUES(gen_random_uuid()::text,actor_id,'rbac.invitations.create',invite.id,jsonb_build_object('user_id',target.id,'expires_at',invite.expires_at));
    RETURN jsonb_build_object('id',invite.id,'user_id',invite.user_id,'expires_at',invite.expires_at,'version',invite.version,'created_at',invite.created_at);
  END IF;

  IF operation='list' THEN
    SELECT jsonb_agg(jsonb_build_object('id',i.id,'user_id',i.user_id,'expires_at',i.expires_at,
      'created_at',i.created_at,'created_by',i.created_by,'redeemed_at',i.redeemed_at,'revoked_at',i.revoked_at,'version',i.version)
      ORDER BY i.created_at DESC,i.id) INTO rows
      FROM (SELECT * FROM sys_user_invite WHERE user_id=input->>'user_id' AND deleted_at IS NULL LIMIT 200) i;
    RETURN jsonb_build_object('rows',coalesce(rows,'[]'::jsonb));
  END IF;

  IF operation='revoke' THEN
    SELECT * INTO invite FROM sys_user_invite WHERE id=input->>'id' AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    IF invite.version IS DISTINCT FROM (input->>'version')::integer THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
    IF invite.redeemed_at IS NOT NULL THEN RAISE EXCEPTION 'INVITE_USED'; END IF;
    UPDATE sys_user_invite SET revoked_at=clock_timestamp(),version=version+1,updated_at=now() WHERE id=invite.id RETURNING * INTO invite;
    INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
      VALUES(gen_random_uuid()::text,actor_id,'rbac.invitations.revoke',invite.id,jsonb_build_object('user_id',invite.user_id));
    RETURN jsonb_build_object('id',invite.id,'user_id',invite.user_id,'revoked_at',invite.revoked_at,'version',invite.version);
  END IF;

  SELECT * INTO target FROM sys_user WHERE id=input->>'user_id' AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF target.version IS DISTINCT FROM (input->>'version')::integer THEN RAISE EXCEPTION 'CONFLICT_VERSION_MISMATCH'; END IF;
  UPDATE sys_user_identity SET deleted_at=clock_timestamp(),version=version+1,updated_at=now()
    WHERE user_id=target.id AND provider='wechat_openid_sha256' AND deleted_at IS NULL;
  UPDATE sys_user_access_token SET revoked_at=clock_timestamp(),version=version+1,updated_at=now()
    WHERE user_id=target.id AND client_scope='miniprogram' AND revoked_at IS NULL;
  UPDATE sys_user SET token_version=token_version+1,version=version+1,updated_at=now() WHERE id=target.id RETURNING * INTO target;
  INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
    VALUES(gen_random_uuid()::text,actor_id,'rbac.users.unbindWechat',target.id,'{}');
  RETURN jsonb_build_object('id',target.id,'version',target.version);
END
$admin$;
REVOKE ALL ON FUNCTION senche.invitation_admin_v1(text,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION senche.native_principal_v1(workspace text, app_id text, identity_hash text, union_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $principal$
DECLARE
  identity_row sys_user_identity%ROWTYPE;
  account sys_user%ROWTYPE;
  grants jsonb;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  IF coalesce(app_id,'') !~ '^wx[A-Za-z0-9]{16,32}$' OR coalesce(identity_hash,'') !~ '^[0-9a-f]{64}$' OR
    (union_hash IS NOT NULL AND union_hash !~ '^[0-9a-f]{64}$')
  THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  SELECT * INTO identity_row FROM sys_user_identity
    WHERE provider='wechat_openid_sha256' AND appid=app_id AND openid=identity_hash AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITE_REQUIRED'; END IF;
  IF identity_row.unionid_digest IS NOT NULL AND union_hash IS NOT NULL AND identity_row.unionid_digest IS DISTINCT FROM union_hash
  THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT * INTO account FROM sys_user WHERE id=identity_row.user_id FOR SHARE;
  IF NOT FOUND OR account.status<>'active' OR account.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
  SELECT jsonb_agg(to_jsonb(g) ORDER BY id,role_id) INTO grants FROM (
    SELECT m.id,m.name,m.type,m.parent_id,m.client_scope,r.id AS role_id,r.data_scope
    FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
    JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL AND m.client_scope IN ('both','miniprogram')
    WHERE ur.user_id=account.id AND ur.deleted_at IS NULL AND
      (m.id<>'sample:export:xlsx' OR account.service_fields#>'{attributes,sampleExport}'='true'::jsonb)
    FOR SHARE OF ur,r,rm,m) g;
  IF grants IS NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  RETURN jsonb_build_object('user',jsonb_build_object('id',account.id,'name',account.name,'dept_id',account.dept_id),
    'access',grants,'identity',identity_row.openid);
END
$principal$;
REVOKE ALL ON FUNCTION senche.native_principal_v1(text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION senche.redeem_invite_v1(workspace text, app_id text, identity_hash text, union_hash text, code_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $redeem$
DECLARE
  invite sys_user_invite%ROWTYPE;
  target sys_user%ROWTYPE;
  identity_row sys_user_identity%ROWTYPE;
  other_identity record;
  attempts integer;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  IF coalesce(app_id,'') !~ '^wx[A-Za-z0-9]{16,32}$' OR coalesce(identity_hash,'') !~ '^[0-9a-f]{64}$' OR
    coalesce(code_hash,'') !~ '^[0-9a-f]{64}$' OR (union_hash IS NOT NULL AND union_hash !~ '^[0-9a-f]{64}$')
  THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  INSERT INTO sys_login_rate(bucket,attempts,resets_at)
    VALUES('invite/'||app_id||'/'||identity_hash,1,clock_timestamp()+interval '15 minutes')
    ON CONFLICT(bucket) DO UPDATE SET
      attempts=CASE WHEN sys_login_rate.resets_at<=clock_timestamp() THEN 1 ELSE sys_login_rate.attempts+1 END,
      resets_at=CASE WHEN sys_login_rate.resets_at<=clock_timestamp() THEN EXCLUDED.resets_at ELSE sys_login_rate.resets_at END
    RETURNING sys_login_rate.attempts INTO attempts;
  IF attempts>10 THEN RETURN jsonb_build_object('denied','RATE_LIMIT'); END IF;

  SELECT * INTO invite FROM sys_user_invite WHERE code_digest=code_hash AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('denied','INVITE_INVALID'); END IF;
  IF invite.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('denied','INVITE_REVOKED'); END IF;
  IF invite.redeemed_at IS NOT NULL THEN RETURN jsonb_build_object('denied','INVITE_USED'); END IF;
  IF invite.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('denied','INVITE_EXPIRED'); END IF;
  SELECT * INTO target FROM sys_user WHERE id=invite.user_id FOR UPDATE;
  IF NOT FOUND OR target.status<>'active' OR target.deleted_at IS NOT NULL THEN RETURN jsonb_build_object('denied','ACCOUNT_DISABLED'); END IF;

  SELECT * INTO identity_row FROM sys_user_identity
    WHERE provider='wechat_openid_sha256' AND appid=app_id AND openid=identity_hash AND deleted_at IS NULL FOR UPDATE;
  IF FOUND AND identity_row.user_id<>target.id THEN RETURN jsonb_build_object('denied','IDENTITY_CONFLICT'); END IF;
  IF EXISTS(SELECT 1 FROM sys_user_identity WHERE user_id=target.id AND provider='wechat_openid_sha256'
    AND deleted_at IS NULL AND (appid,openid) IS DISTINCT FROM (app_id,identity_hash))
  THEN RETURN jsonb_build_object('denied','IDENTITY_CONFLICT'); END IF;
  IF FOUND AND identity_row.unionid_digest IS NOT NULL AND union_hash IS NOT NULL AND identity_row.unionid_digest IS DISTINCT FROM union_hash
  THEN RETURN jsonb_build_object('denied','UNAUTHORIZED'); END IF;

  INSERT INTO sys_user_identity(id,user_id,provider,appid,openid,unionid_digest)
    VALUES('wx-'||gen_random_uuid()::text,target.id,'wechat_openid_sha256',app_id,identity_hash,union_hash)
    ON CONFLICT(provider,openid) DO UPDATE SET appid=EXCLUDED.appid,user_id=EXCLUDED.user_id,
      unionid_digest=coalesce(EXCLUDED.unionid_digest,sys_user_identity.unionid_digest),deleted_at=NULL,
      version=sys_user_identity.version+1,updated_at=now()
    RETURNING * INTO identity_row;
  UPDATE sys_user_invite SET redeemed_at=clock_timestamp(),redeemed_identity_digest=identity_hash,
    version=version+1,updated_at=now() WHERE id=invite.id AND redeemed_at IS NULL RETURNING * INTO invite;
  IF NOT FOUND THEN RETURN jsonb_build_object('denied','INVITE_USED'); END IF;
  INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
    VALUES(gen_random_uuid()::text,target.id,'auth.inviteRedeem',invite.id,jsonb_build_object('appid',app_id));
  RETURN senche.native_principal_v1(workspace,app_id,identity_hash,union_hash);
END
$redeem$;
REVOKE ALL ON FUNCTION senche.redeem_invite_v1(text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.senche_native_auth_v1(
  workspace text, operation text, app_id text, identity_hash text, union_hash text, code_digest text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $native$
BEGIN
  IF operation='session' THEN RETURN senche.native_principal_v1(workspace,app_id,identity_hash,union_hash); END IF;
  IF operation='redeem' THEN RETURN senche.redeem_invite_v1(workspace,app_id,identity_hash,union_hash,code_digest); END IF;
  RAISE EXCEPTION 'INVALID_INPUT';
END
$native$;
REVOKE ALL ON FUNCTION public.senche_native_auth_v1(text,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_native_auth_v1(text,text,text,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.senche_invitation_admin_v1(workspace text, access_hash text, operation text, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $admin_rpc$
DECLARE actor jsonb;
BEGIN
  actor:=senche.stage_actor_v1(workspace,access_hash,'web');
  RETURN senche.invitation_admin_v1(workspace,actor#>>'{user,id}',operation,input);
END
$admin_rpc$;
REVOKE ALL ON FUNCTION public.senche_invitation_admin_v1(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_invitation_admin_v1(text,text,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION senche.project_mp_warehouse(workspace text, identity_hash text, access_hash text, sample_id_filter text, scope_permission text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $body$
DECLARE
  member sys_user%rowtype;
  admission sys_mp_allowlist%rowtype;
  ticket sys_user_access_token%rowtype;
  access_rows jsonb;
  principal jsonb;
  app_id text;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  IF coalesce(identity_hash,'') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF left(coalesce(access_hash,''),7)='native:' THEN
    app_id:=substring(access_hash from 8);
    principal:=senche.native_principal_v1(workspace,app_id,identity_hash,NULL);
    SELECT * INTO member FROM sys_user WHERE id=principal#>>'{user,id}' AND status='active' AND deleted_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
    access_rows:=principal->'access';
    RETURN senche.project_warehouse_read(member,access_rows,identity_hash,sample_id_filter,scope_permission);
  END IF;
  IF coalesce(access_hash,'') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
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
  RETURN senche.project_warehouse_read(member,access_rows,identity_hash,sample_id_filter,scope_permission);
END
$body$;
REVOKE ALL ON FUNCTION senche.project_mp_warehouse(text,text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.senche_native_read_v1(workspace text, app_id text, identity_hash text, sample_id_filter text, request_id text, scope_permission text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $read$
DECLARE snapshot jsonb; receipt jsonb;
BEGIN
  IF request_id IS NOT NULL AND request_id !~ '^[A-Za-z0-9-]{16,96}$' THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  snapshot:=senche.project_mp_warehouse(workspace,identity_hash,'native:'||app_id,sample_id_filter,scope_permission);
  IF request_id IS NULL THEN RETURN snapshot; END IF;
  SELECT body INTO receipt FROM senche.gateway_warehouse_fragment
    WHERE path='["root","createRequests"]' AND entry='/' || (snapshot->>'userId') || ':' || request_id;
  RETURN snapshot || jsonb_build_object('requestReceipts',CASE WHEN FOUND
    THEN jsonb_build_object((snapshot->>'userId') || ':' || request_id,receipt) ELSE '{}'::jsonb END);
END
$read$;
REVOKE ALL ON FUNCTION public.senche_native_read_v1(text,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_native_read_v1(text,text,text,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.senche_native_material_v1(workspace text, app_id text, identity_hash text, operation text, input jsonb, request_key text, fingerprint text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $material$
DECLARE actor jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(78401103);
  actor:=senche.native_principal_v1(workspace,app_id,identity_hash,NULL);
  RETURN senche.stage_material_v1(workspace,actor#>>'{user,id}','miniprogram',operation,input,request_key,fingerprint);
END
$material$;
REVOKE ALL ON FUNCTION public.senche_native_material_v1(text,text,text,text,jsonb,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_native_material_v1(text,text,text,text,jsonb,text,text) TO service_role;

CREATE OR REPLACE FUNCTION senche.native_web_code_v1(workspace text, app_id text, identity_hash text, code_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $web_code$
DECLARE principal jsonb; account sys_user%ROWTYPE;
BEGIN
  IF coalesce(code_hash,'') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  principal:=senche.native_principal_v1(workspace,app_id,identity_hash,NULL);
  SELECT * INTO account FROM sys_user WHERE id=principal#>>'{user,id}' FOR SHARE;
  INSERT INTO sys_web_login_code(digest,user_id,identity_digest,token_version,expires_at)
    VALUES(code_hash,account.id,identity_hash,account.token_version,clock_timestamp()+interval '60 seconds');
  RETURN principal;
END
$web_code$;
REVOKE ALL ON FUNCTION senche.native_web_code_v1(text,text,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.senche_native_auth_v1(
  workspace text, operation text, app_id text, identity_hash text, union_hash text, code_digest text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $native$
BEGIN
  IF operation='session' THEN RETURN senche.native_principal_v1(workspace,app_id,identity_hash,union_hash); END IF;
  IF operation='redeem' THEN RETURN senche.redeem_invite_v1(workspace,app_id,identity_hash,union_hash,code_digest); END IF;
  IF operation='issue' THEN RETURN senche.native_web_code_v1(workspace,app_id,identity_hash,code_digest); END IF;
  RAISE EXCEPTION 'INVALID_INPUT';
END
$native$;
REVOKE ALL ON FUNCTION public.senche_native_auth_v1(text,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_native_auth_v1(text,text,text,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.senche_web_logout_v1(workspace text, presented_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $logout$
DECLARE ticket sys_user_access_token%ROWTYPE;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  IF coalesce(presented_hash,'') !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT t.* INTO ticket FROM sys_user_access_token t
    JOIN sys_user u ON u.id=t.user_id AND u.token_version=t.token_version
    WHERE t.client_scope='web' AND (t.token_digest=presented_hash OR t.refresh_digest=presented_hash)
    FOR UPDATE OF t,u;
  IF FOUND THEN
    UPDATE sys_user SET token_version=token_version+1,updated_at=now() WHERE id=ticket.user_id;
    UPDATE sys_user_access_token SET revoked_at=clock_timestamp(),version=version+1,updated_at=now()
      WHERE user_id=ticket.user_id AND client_scope='web' AND revoked_at IS NULL;
  END IF;
  RETURN '{}'::jsonb;
END
$logout$;
REVOKE ALL ON FUNCTION public.senche_web_logout_v1(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_web_logout_v1(text,text) TO service_role;

CREATE OR REPLACE FUNCTION senche.web_member_access(workspace text, account_id text, wx_hash text, expected_version integer)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $body$
DECLARE
  member sys_user%ROWTYPE;
  permitted jsonb;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  SELECT * INTO member FROM sys_user WHERE id=account_id FOR SHARE;
  IF NOT FOUND OR member.status<>'active' OR member.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
  IF expected_version IS DISTINCT FROM member.token_version OR coalesce(wx_hash,'') !~ '^[0-9a-f]{64}$' OR NOT EXISTS
    (SELECT 1 FROM sys_user_identity WHERE user_id=account_id AND provider='wechat_openid_sha256'
       AND openid=wx_hash AND deleted_at IS NULL FOR SHARE)
  THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT jsonb_agg(to_jsonb(grant_row) ORDER BY id,role_id) INTO permitted FROM (
    SELECT m.id,m.name,m.type,m.parent_id,m.client_scope,r.id AS role_id,r.data_scope
    FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
    JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL AND m.client_scope IN ('both','web')
    WHERE ur.user_id=account_id AND ur.deleted_at IS NULL AND
      (m.id<>'sample:export:xlsx' OR member.service_fields#>'{attributes,sampleExport}'='true'::jsonb)
    FOR SHARE OF ur,r,rm,m
  ) grant_row;
  IF permitted IS NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  RETURN jsonb_build_object('user', jsonb_build_object('id',member.id,'name',member.name,'dept_id',member.dept_id),'access',permitted,
  'expires_in',(SELECT access_seconds FROM senche.session_policy_v1()),
  'refresh_expires_in',(SELECT refresh_seconds FROM senche.session_policy_v1()));
END
$body$;
REVOKE ALL ON FUNCTION senche.web_member_access(text,text,text,integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION senche.stage_actor_v1(workspace text, access_hash text, client text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $actor$
DECLARE t sys_user_access_token%ROWTYPE; u sys_user%ROWTYPE; grants jsonb; wx text;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  SELECT * INTO t FROM sys_user_access_token WHERE token_digest=access_hash AND client_scope=client
    AND revoked_at IS NULL AND deleted_at IS NULL AND expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
  SELECT * INTO u FROM sys_user WHERE id=t.user_id AND status='active' AND deleted_at IS NULL AND token_version=t.token_version FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
  SELECT openid INTO wx FROM sys_user_identity WHERE user_id=u.id AND provider='wechat_openid_sha256' AND deleted_at IS NULL FOR SHARE;
  IF client='miniprogram' AND (wx IS NULL OR wx IS DISTINCT FROM t.identity_digest) THEN RAISE EXCEPTION 'SESSION_REVOKED'; END IF;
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

CREATE OR REPLACE FUNCTION public.senche_web_snapshot_v1(workspace text, access_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $web$
DECLARE
  actor jsonb;
  member sys_user%ROWTYPE;
  identity text;
BEGIN
  actor := senche.web_session_actor(workspace,access_hash);
  SELECT * INTO STRICT member FROM sys_user WHERE id=actor#>>'{user,id}';
  SELECT coalesce((SELECT openid FROM sys_user_identity WHERE user_id=member.id AND provider='wechat_openid_sha256' AND deleted_at IS NULL LIMIT 1),member.service_fields#>>'{proof,identity}') INTO identity;
  RETURN senche.project_warehouse_read(member,actor->'access',identity,NULL,'sample:list:view');
END
$web$;
REVOKE ALL ON FUNCTION public.senche_web_snapshot_v1(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.senche_web_snapshot_v1(text,text) TO service_role;
