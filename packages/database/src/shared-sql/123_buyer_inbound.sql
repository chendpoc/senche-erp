SET LOCAL search_path=senche,pg_catalog,pg_temp;
SELECT senche.apply_buyer_inbound_grants();

-- Extend the existing RPC inside its version, idempotency and revocation transaction.
DO $migration$
DECLARE
  listing text:=pg_get_functiondef('senche.stage_rbac_rows(text)'::regprocedure);
  command text:=pg_get_functiondef('public.senche_stage_rbac_v1(text,text,text,text,jsonb,text,text)'::regprocedure);
BEGIN
  listing:=replace(listing,'username,dept_id,phone_masked,',
    'username,dept_id,phone_masked,EXISTS(SELECT FROM sys_user_role WHERE user_id=s.id AND deleted_at IS NULL AND inbound_confirm) AS inbound_confirm,');
  command:=replace(command,$old$'role_ids','status','username'$old$,$new$'role_ids','status','username','inbound_confirm'$new$);
  command:=replace(command,$old$    ELSIF resource='menus' THEN$old$,$new$
      IF input?'inbound_confirm' THEN
        IF NOT root THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
        IF jsonb_typeof(input->'inbound_confirm') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
        UPDATE sys_user_role SET inbound_confirm=(input->>'inbound_confirm')::boolean,version=version+1,updated_at=now()
          WHERE user_id=key_id AND role_id='internal_buyer' AND deleted_at IS NULL;
        IF NOT FOUND THEN RAISE EXCEPTION 'INVALID_ARGUMENT'; END IF;
      END IF;
    ELSIF resource='menus' THEN$new$);
  IF strpos(listing,'AS inbound_confirm')=0 OR strpos(command,'SET inbound_confirm')=0 THEN
    RAISE EXCEPTION 'Unexpected RBAC definition';
  END IF;
  EXECUTE listing;
  EXECUTE command;
END $migration$;
