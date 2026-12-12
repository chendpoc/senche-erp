-- Keep active identity ownership independent of login rate limiting.

CREATE FUNCTION senche.revoke_disabled_user_invites_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  UPDATE sys_user_invite SET revoked_at=clock_timestamp(),version=version+1,updated_at=now()
    WHERE user_id=NEW.id AND redeemed_at IS NULL AND revoked_at IS NULL AND deleted_at IS NULL;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION senche.revoke_disabled_user_invites_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER revoke_disabled_user_invites AFTER UPDATE OF status,deleted_at ON sys_user
  FOR EACH ROW WHEN (OLD.status='active' AND OLD.deleted_at IS NULL AND (NEW.status<>'active' OR NEW.deleted_at IS NOT NULL))
  EXECUTE FUNCTION senche.revoke_disabled_user_invites_v1();

-- Legacy writers may still encounter native rows. Only an explicit unbind can free one.
CREATE FUNCTION senche.preserve_native_identity_owner_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  IF (NEW.user_id,NEW.appid,NEW.provider,NEW.openid) IS DISTINCT FROM
     (OLD.user_id,OLD.appid,OLD.provider,OLD.openid)
  THEN RAISE EXCEPTION 'IDENTITY_CONFLICT'; END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION senche.preserve_native_identity_owner_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER preserve_native_identity_owner BEFORE UPDATE OF user_id,appid,provider,openid ON sys_user_identity
  FOR EACH ROW WHEN (OLD.provider='wechat_openid_sha256' AND OLD.appid IS NOT NULL AND OLD.deleted_at IS NULL)
  EXECUTE FUNCTION senche.preserve_native_identity_owner_v1();

CREATE OR REPLACE FUNCTION senche.invitation_admin_v1(workspace text, actor_id text, operation text, input jsonb)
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
  UPDATE sys_user_invite SET revoked_at=clock_timestamp(),version=version+1,updated_at=now()
    WHERE user_id=target.id AND redeemed_at IS NULL AND revoked_at IS NULL AND deleted_at IS NULL;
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

CREATE OR REPLACE FUNCTION senche.redeem_invite_v1(workspace text, app_id text, identity_hash text, union_hash text, code_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $redeem$
DECLARE
  invite sys_user_invite%ROWTYPE;
  target sys_user%ROWTYPE;
  identity_row sys_user_identity%ROWTYPE;
  attempts integer;
  invited_user text;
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

  SELECT user_id INTO invited_user FROM sys_user_invite WHERE code_digest=code_hash AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN jsonb_build_object('denied','INVITE_INVALID'); END IF;
  -- Match admin unbind and disable: user first, then invitation, then identity.
  SELECT * INTO target FROM sys_user WHERE id=invited_user FOR UPDATE;
  IF NOT FOUND OR target.status<>'active' OR target.deleted_at IS NOT NULL THEN RETURN jsonb_build_object('denied','ACCOUNT_DISABLED'); END IF;
  SELECT * INTO invite FROM sys_user_invite WHERE code_digest=code_hash AND user_id=target.id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('denied','INVITE_INVALID'); END IF;
  IF invite.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('denied','INVITE_REVOKED'); END IF;
  IF invite.redeemed_at IS NOT NULL THEN RETURN jsonb_build_object('denied','INVITE_USED'); END IF;
  IF invite.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('denied','INVITE_EXPIRED'); END IF;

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
    WHERE sys_user_identity.deleted_at IS NOT NULL
      OR (sys_user_identity.user_id=EXCLUDED.user_id AND sys_user_identity.appid=EXCLUDED.appid)
    RETURNING * INTO identity_row;
  IF NOT FOUND THEN RETURN jsonb_build_object('denied','IDENTITY_CONFLICT'); END IF;
  UPDATE sys_user_invite SET redeemed_at=clock_timestamp(),redeemed_identity_digest=identity_hash,
    version=version+1,updated_at=now() WHERE id=invite.id AND redeemed_at IS NULL RETURNING * INTO invite;
  IF NOT FOUND THEN RETURN jsonb_build_object('denied','INVITE_USED'); END IF;
  INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
    VALUES(gen_random_uuid()::text,target.id,'auth.inviteRedeem',invite.id,jsonb_build_object('appid',app_id));
  RETURN senche.native_principal_v1(workspace,app_id,identity_hash,union_hash);
END
$redeem$;
