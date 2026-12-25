SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Deletion releases the WeChat binding; disabling does not.
CREATE FUNCTION senche.release_deleted_member_identity_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  UPDATE sys_user_identity SET deleted_at=clock_timestamp(),version=version+1,updated_at=now()
    WHERE user_id=NEW.id AND provider='wechat_openid_sha256' AND deleted_at IS NULL;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION senche.release_deleted_member_identity_v1() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER release_deleted_member_identity AFTER UPDATE OF deleted_at ON sys_user
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION senche.release_deleted_member_identity_v1();

-- Release bindings left by earlier account deletions.
UPDATE sys_user_identity i SET deleted_at=clock_timestamp(),version=i.version+1,updated_at=now()
  FROM sys_user u WHERE i.user_id=u.id AND u.deleted_at IS NOT NULL
    AND i.provider='wechat_openid_sha256' AND i.deleted_at IS NULL;

CREATE OR REPLACE FUNCTION public.senche_member_join_v1(workspace text, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  item member_invite%ROWTYPE;
  uid text:=gen_random_uuid()::text;
  login_name text:=input->>'username';
  channel text:=input->>'client';
  wx text:=input->>'identity';
  principal jsonb;
  conflict boolean;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  PERFORM pg_advisory_xact_lock_shared(78401103);
  IF coalesce(input->>'digest','') !~ '^[0-9a-f]{64}$' OR coalesce(input->>'source','') !~ '^[0-9a-f]{64}$'
    THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  IF channel='web' THEN
    IF coalesce(login_name,'') !~ '^[a-zA-Z][a-zA-Z0-9_.-]{2,63}$' OR wx IS NOT NULL
      OR coalesce(input->>'hash','') !~ '^scrypt1\$[a-f0-9]{32}\$[a-f0-9]{128}$'
      THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  ELSIF channel='miniprogram' THEN
    IF coalesce(wx,'') !~ '^[0-9a-f]{64}$' OR login_name IS NOT NULL OR input?'hash'
      OR wx IS DISTINCT FROM input->>'source' THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  ELSE RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  IF NOT stage_budget_v1('member/'||channel||'/'||(input->>'source'),30,900)
    THEN RETURN '{"denied":"RATE_LIMIT"}'; END IF;
  SELECT * INTO item FROM member_invite WHERE digest=input->>'digest' FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"denied":"INVITE_INVALID"}'; END IF;
  IF item.revoked_at IS NOT NULL THEN RETURN '{"denied":"INVITE_REVOKED"}'; END IF;
  IF item.used>=item.max_uses THEN RETURN '{"denied":"INVITE_EXHAUSTED"}'; END IF;
  IF item.expires_at<=clock_timestamp() THEN RETURN '{"denied":"INVITE_EXPIRED"}'; END IF;

  IF (item.dept_id IS NOT NULL AND NOT EXISTS(SELECT FROM sys_dept WHERE id=item.dept_id AND deleted_at IS NULL))
    OR NOT EXISTS(SELECT FROM sys_user u JOIN sys_user_role ur ON ur.user_id=u.id AND ur.deleted_at IS NULL
      JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
      JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
      JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL
      WHERE u.id=item.created_by AND u.status='active' AND u.deleted_at IS NULL
        AND m.id='sys:user:manage' AND m.client_scope IN ('both','web'))
    OR (item.sample_export AND NOT invite_can_export(item.created_by,item.roles))
    OR NOT item.roles <@ ARRAY(SELECT id FROM invite_grantable_roles(item.created_by))
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;

  SELECT bool_or(u.status<>'active' OR u.deleted_at IS NOT NULL OR i.deleted_at IS NOT NULL OR
     NOT EXISTS(SELECT FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
       JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL WHERE ur.user_id=u.id AND ur.deleted_at IS NULL))
    INTO conflict FROM sys_user u LEFT JOIN sys_user_identity i ON i.user_id=u.id AND i.provider='wechat_openid_sha256'
    WHERE u.username=login_name OR (u.deleted_at IS NULL AND
      (i.openid=wx OR i.unionid_digest=input->>'union'));
  IF conflict THEN RETURN '{"denied":"ACCOUNT_DISABLED"}'; END IF;
  IF conflict IS NOT NULL THEN RETURN '{"denied":"ACCOUNT_EXISTS"}'; END IF;

  INSERT INTO sys_user(id,name,username,password_hash,dept_id,status,service_fields)
    VALUES(uid,coalesce(login_name,'成员-'||right(uid,6)),login_name,input->>'hash',item.dept_id,'active',
      CASE WHEN item.sample_export THEN '{"attributes":{"sampleExport":true}}'::jsonb ELSE '{}'::jsonb END);
  INSERT INTO sys_user_role(id,user_id,role_id)
    SELECT gen_random_uuid()::text,uid,role FROM unnest(item.roles) role;
  IF channel='web' THEN
    principal:=public.senche_stage_auth_v1(workspace,'password',jsonb_build_object(
      'uid',uid,'hash',input->>'hash','version',1,'client','web','access',input->>'access','refresh',input->>'refresh'));
  ELSE
    INSERT INTO sys_user_identity(id,user_id,provider,appid,openid,unionid_digest)
      VALUES(gen_random_uuid()::text,uid,'wechat_openid_sha256',input->>'appid',wx,input->>'union')
      ON CONFLICT (provider,openid) DO UPDATE
        SET user_id=EXCLUDED.user_id,appid=EXCLUDED.appid,unionid_digest=EXCLUDED.unionid_digest,
            deleted_at=NULL,version=sys_user_identity.version+1,updated_at=now()
        WHERE sys_user_identity.deleted_at IS NOT NULL
          AND EXISTS (SELECT FROM sys_user WHERE id=sys_user_identity.user_id AND deleted_at IS NOT NULL);
    IF NOT FOUND THEN RAISE unique_violation; END IF;
    principal:=senche.native_principal_v1(workspace,input->>'appid',wx,input->>'union');
  END IF;
  UPDATE member_invite SET used=used+1 WHERE id=item.id AND used<max_uses AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITE_EXPIRED'; END IF;
  INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
    VALUES(gen_random_uuid()::text,uid,'member.invite.redeem',item.id,jsonb_build_object('client',channel));
  RETURN principal;
EXCEPTION WHEN unique_violation THEN
  RETURN '{"denied":"ACCOUNT_EXISTS"}';
END
$$;
REVOKE ALL ON FUNCTION public.senche_member_join_v1(text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_member_join_v1(text,jsonb) TO service_role;
