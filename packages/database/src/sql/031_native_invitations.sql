ALTER TABLE sys_user_identity ADD COLUMN appid text;
CREATE UNIQUE INDEX sys_wechat_app_openid ON sys_user_identity (appid,openid)
  WHERE provider='wechat_openid_sha256' AND deleted_at IS NULL;

CREATE TABLE sys_user_invite (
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
CREATE INDEX sys_user_invite_user ON sys_user_invite (user_id,created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX sys_user_invite_expiry ON sys_user_invite (expires_at) WHERE redeemed_at IS NULL AND revoked_at IS NULL AND deleted_at IS NULL;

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
