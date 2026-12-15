-- Match the existing RBAC delegation rule across web and mobile grants.
CREATE FUNCTION senche.invite_grantable_roles(actor_id text)
RETURNS TABLE(id text,name text) LANGUAGE sql STABLE SECURITY INVOKER
SET search_path=pg_catalog,senche,pg_temp AS $$
  WITH actor_roles AS (
    SELECT r.id,r.data_scope,u.service_fields FROM sys_user u
    JOIN sys_user_role ur ON ur.user_id=u.id AND ur.deleted_at IS NULL
    JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    WHERE u.id=actor_id AND u.status='active' AND u.deleted_at IS NULL
  ), grants AS (
    SELECT ar.id AS grant_role,ar.data_scope,m.id AS menu FROM actor_roles ar
    JOIN sys_role_menu rm ON rm.role_id=ar.id AND rm.deleted_at IS NULL
    JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL
    WHERE m.id <> 'sample:export:xlsx' OR ar.service_fields #> '{attributes,sampleExport}'='true'::jsonb
  )
  SELECT candidate.id,candidate.name FROM sys_role candidate WHERE candidate.deleted_at IS NULL AND (
    EXISTS(SELECT 1 FROM actor_roles WHERE actor_roles.id='super_admin') OR
    (candidate.id <> 'super_admin' AND NOT EXISTS(
      SELECT 1 FROM sys_role_menu wanted WHERE wanted.role_id=candidate.id AND wanted.deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM grants g WHERE g.menu=wanted.menu_id AND
        (g.data_scope='ALL' OR (g.data_scope='SELF' AND candidate.data_scope='SELF')
         OR g.grant_role=candidate.id))
    )))
$$;
REVOKE ALL ON FUNCTION senche.invite_grantable_roles(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE senche.member_invite (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  digest text UNIQUE NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  dept_id text NOT NULL REFERENCES senche.sys_dept,
  roles text[] NOT NULL CHECK (cardinality(roles)>0),
  sample_export boolean NOT NULL DEFAULT false,
  remark text NOT NULL CHECK (length(remark)<=200),
  max_uses integer NOT NULL CHECK (max_uses BETWEEN 1 AND 10),
  used integer NOT NULL DEFAULT 0 CHECK (used BETWEEN 0 AND max_uses),
  created_by text NOT NULL REFERENCES senche.sys_user,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at>created_at AND expires_at<=created_at+interval '24 hours')
);
REVOKE ALL ON senche.member_invite FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION senche.invite_can_export(actor_id text, presets text[]) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,senche,pg_temp AS $$
  SELECT EXISTS(SELECT FROM sys_role_menu rm JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL
    WHERE rm.role_id=ANY(presets) AND rm.menu_id='sample:export:xlsx' AND rm.deleted_at IS NULL)
    AND EXISTS(SELECT FROM sys_user u JOIN sys_user_role ur ON ur.user_id=u.id AND ur.deleted_at IS NULL
      JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
      JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
      WHERE u.id=actor_id AND u.status='active' AND u.deleted_at IS NULL
        AND rm.menu_id='sample:export:xlsx' AND u.service_fields#>'{attributes,sampleExport}'='true'::jsonb);
$$;
REVOKE ALL ON FUNCTION senche.invite_can_export(text,text[]) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.senche_member_admin_v1(workspace text, access_hash text, operation text, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  actor jsonb;
  uid text;
  item member_invite%ROWTYPE;
  presets text[];
  records jsonb;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  PERFORM pg_advisory_xact_lock_shared(78401103);
  actor:=senche.stage_actor_v1(workspace,access_hash,'web');
  uid:=actor#>>'{user,id}';
  IF NOT EXISTS (SELECT FROM jsonb_array_elements(actor->'access') a WHERE a->>'id'='sys:user:manage')
    THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  IF operation='list' THEN
    SELECT jsonb_agg(to_jsonb(i)-'digest'||jsonb_build_object('state',
      CASE WHEN revoked_at IS NOT NULL THEN '已作废' WHEN used=max_uses THEN '已用完'
        WHEN expires_at<=clock_timestamp() THEN '已过期' WHEN used=0 THEN '未使用' ELSE '使用中' END)
      ORDER BY created_at DESC,id) INTO records
      FROM (SELECT * FROM member_invite ORDER BY created_at DESC,id LIMIT 200 OFFSET coalesce((input->>'offset')::int,0)) i;
    RETURN jsonb_build_object('rows',coalesce(records,'[]'::jsonb),
      'roles',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'canExport',invite_can_export(uid,ARRAY[id])) ORDER BY name),'[]'::jsonb)
        FROM invite_grantable_roles(uid)));
  ELSIF operation='create' THEN
    IF coalesce(input->>'minutes','') !~ '^[1-9][0-9]{0,3}$' OR (input->>'minutes')::int>1440
       OR coalesce(input->>'maxUses','') !~ '^([1-9]|10)$' THEN RAISE EXCEPTION 'INVITE_RANGE'; END IF;
    presets:=ARRAY(SELECT DISTINCT jsonb_array_elements_text(input->'roles'));
    IF cardinality(presets)=0 OR cardinality(presets)<>(SELECT count(*) FROM invite_grantable_roles(uid) WHERE id=ANY(presets))
      OR NOT EXISTS(SELECT FROM sys_dept WHERE id=input->>'dept_id' AND deleted_at IS NULL)
      THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
    IF (input->>'sampleExport')::boolean AND NOT invite_can_export(uid,presets) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    INSERT INTO member_invite(digest,dept_id,roles,remark,max_uses,created_by,expires_at,sample_export)
      VALUES(input->>'digest',input->>'dept_id',presets,coalesce(input->>'remark',''),(input->>'maxUses')::int,
        uid,statement_timestamp()+make_interval(mins=>(input->>'minutes')::int),coalesce((input->>'sampleExport')::boolean,false)) RETURNING * INTO item;
  ELSIF operation='revoke' THEN
    UPDATE member_invite SET revoked_at=clock_timestamp() WHERE id=input->>'id' AND revoked_at IS NULL
      AND used<max_uses AND expires_at>clock_timestamp() RETURNING * INTO item;
    IF NOT FOUND THEN RAISE EXCEPTION 'VERSION_CONFLICT'; END IF;
  ELSE RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
    VALUES(gen_random_uuid()::text,uid,'member.invite.'||operation,item.id,
      jsonb_build_object('dept_id',item.dept_id,'roles',item.roles,'sampleExport',item.sample_export,'maxUses',item.max_uses,'expires_at',item.expires_at));
  RETURN to_jsonb(item)-'digest';
END
$$;
REVOKE ALL ON FUNCTION public.senche_member_admin_v1(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_member_admin_v1(text,text,text,jsonb) TO service_role;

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

  IF NOT EXISTS(SELECT FROM sys_dept WHERE id=item.dept_id AND deleted_at IS NULL)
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
    WHERE u.username=login_name OR i.openid=wx OR i.unionid_digest=input->>'union';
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
      VALUES(gen_random_uuid()::text,uid,'wechat_openid_sha256',input->>'appid',wx,input->>'union');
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
