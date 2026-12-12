-- Only the cloud function exchanges native WeChat proofs and mints random tokens.
-- PostgREST runs each RPC in one transaction. An exception rolls back the entire operation.
CREATE FUNCTION public.senche_mp_auth_v1(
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
  IF workspace IS DISTINCT FROM '65bfcd63b4754c74' OR NOT EXISTS
    (SELECT 1 FROM gateway_workspace WHERE singleton AND workspace_id=workspace FOR SHARE)
  THEN RAISE EXCEPTION 'TARGET'; END IF;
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
    VALUES(gen_random_uuid()::text,account_id,access_hash,refresh_hash,clock_timestamp()+interval '15 minutes',
      clock_timestamp()+interval '7 days','miniprogram',account.token_version,identity_hash);
  IF operation='refresh' THEN
    UPDATE sys_user_access_token SET revoked_at=now(),version=version+1,updated_at=now() WHERE id=ticket.id;
  END IF;
  RETURN jsonb_build_object('user',jsonb_build_object('id',account.id,'name',account.name,'dept_id',account.dept_id),'access',access_rows);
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
