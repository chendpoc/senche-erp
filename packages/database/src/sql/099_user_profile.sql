-- Personal profile shared by Web and miniprogram. Stored in sys_user.service_fields.profile
-- and mirrored to sys_user.name so existing name projections stay consistent.
CREATE OR REPLACE FUNCTION senche.stage_profile_v1(uid text, operation text, input jsonb)
RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE
  account sys_user%ROWTYPE;
  profile jsonb;
  v_name text;
  v_phone text;
  v_department text;
  v_position text;
  v_updated text;
BEGIN
  IF operation NOT IN ('profile.get','profile.update') OR jsonb_typeof(input) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'INVALID_ARGUMENT';
  END IF;
  SELECT * INTO account FROM sys_user WHERE id=uid AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND OR account.status<>'active' THEN RAISE EXCEPTION 'ACCOUNT_DISABLED'; END IF;
  profile:=coalesce(account.service_fields->'profile','{}'::jsonb);
  IF operation='profile.get' THEN
    RETURN jsonb_build_object(
      'id',account.id,
      'name',coalesce(nullif(profile->>'name',''),account.name),
      'phone',coalesce(profile->>'phone',''),
      'department',coalesce(profile->>'department',''),
      'position',coalesce(profile->>'position',''),
      'complete',coalesce((profile->>'complete')::boolean,false),
      'updatedAt',coalesce(profile->>'updatedAt',''));
  END IF;
  IF input - ARRAY['name','phone','department','position'] <> '{}'::jsonb THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  v_name:=btrim(coalesce(input->>'name',''));
  v_phone:=btrim(coalesce(input->>'phone',''));
  v_department:=btrim(coalesce(input->>'department',''));
  v_position:=btrim(coalesce(input->>'position',''));
  IF length(v_name) NOT BETWEEN 1 AND 40
    OR v_phone !~ '^1[3-9][0-9]{9}$'
    OR length(v_department)>60
    OR length(v_position)>60
  THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
  v_updated:=to_char(clock_timestamp() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS');
  profile:=jsonb_build_object('name',v_name,'phone',v_phone,'department',v_department,
    'position',v_position,'complete',true,'updatedAt',v_updated);
  UPDATE sys_user SET name=v_name,
    service_fields=jsonb_set(coalesce(service_fields,'{}'::jsonb),'{profile}',profile,true),
    version=version+1, updated_at=now()
    WHERE id=uid RETURNING * INTO account;
  INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
    VALUES(gen_random_uuid()::text,uid,'profile.update',uid,'{}');
  RETURN jsonb_build_object('id',account.id,'name',v_name,'phone',v_phone,
    'department',v_department,'position',v_position,'complete',true,'updatedAt',v_updated);
END $$;
REVOKE ALL ON FUNCTION senche.stage_profile_v1(text,text,jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.senche_profile_v1(workspace text, app_id text, identity_hash text, operation text, input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE principal jsonb;
BEGIN
  PERFORM senche.require_workspace_v1(workspace);
  IF coalesce(app_id,'') !~ '^wx[A-Za-z0-9]{16,32}$' OR coalesce(identity_hash,'') !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_ARGUMENT';
  END IF;
  principal:=senche.native_principal_v1(workspace,app_id,identity_hash,NULL);
  RETURN senche.stage_profile_v1(principal#>>'{user,id}',operation,coalesce(input,'{}'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.senche_profile_v1(text,text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.senche_profile_v1(text,text,text,text,jsonb) TO service_role;

-- Invitation records expose the members that joined through the code and the profile they filled.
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
    SELECT jsonb_agg(to_jsonb(i)-'digest'-'dept_id'||jsonb_build_object('state',
      CASE WHEN revoked_at IS NOT NULL THEN '已作废' WHEN used=max_uses THEN '已用完'
        WHEN expires_at<=clock_timestamp() THEN '已过期' WHEN used=0 THEN '未使用' ELSE '使用中' END,
      'users',coalesce((
        SELECT jsonb_agg(jsonb_build_object('id',u.id,'name',u.name,
          'profile',coalesce(u.service_fields->'profile','{}'::jsonb),'redeemed_at',l.created_at)
          ORDER BY l.created_at DESC,l.id DESC)
        FROM sys_audit_log l JOIN sys_user u ON u.id=l.actor_id
        WHERE l.action='member.invite.redeem' AND l.object_id=i.id),'[]'::jsonb))
      ORDER BY created_at DESC,id) INTO records
      FROM (SELECT * FROM member_invite ORDER BY created_at DESC,id LIMIT 200 OFFSET coalesce((input->>'offset')::int,0)) i;
    RETURN jsonb_build_object('rows',coalesce(records,'[]'::jsonb),
      'roles',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'canExport',invite_can_export(uid,ARRAY[id])) ORDER BY name),'[]'::jsonb)
        FROM invite_grantable_roles(uid) WHERE id IN ('external_buyer','internal_buyer','warehouse_manager','super_admin')));
  ELSIF operation='create' THEN
    IF coalesce(input->>'minutes','') !~ '^[1-9][0-9]{0,3}$' OR (input->>'minutes')::int>1440
       OR coalesce(input->>'maxUses','') !~ '^([1-9]|10)$' THEN RAISE EXCEPTION 'INVITE_RANGE'; END IF;
    presets:=ARRAY(SELECT DISTINCT jsonb_array_elements_text(input->'roles'));
    IF jsonb_array_length(input->'roles') IS DISTINCT FROM 1 OR cardinality(presets)<>1
      OR presets[1] NOT IN ('external_buyer','internal_buyer','warehouse_manager','super_admin') OR cardinality(presets)<>(SELECT count(*) FROM invite_grantable_roles(uid) WHERE id=ANY(presets))
      THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
    IF (input->>'sampleExport')::boolean AND NOT invite_can_export(uid,presets) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    INSERT INTO member_invite(digest,dept_id,roles,remark,max_uses,created_by,expires_at,sample_export)
      VALUES(input->>'digest',NULL,presets,coalesce(input->>'remark',''),(input->>'maxUses')::int,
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
