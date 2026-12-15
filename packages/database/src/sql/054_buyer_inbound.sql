SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- An account grant belongs to one active buyer membership. Removing the role
-- discards the grant even if the same membership row is later reactivated.
ALTER TABLE sys_user_role ADD COLUMN inbound_confirm boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT inbound_confirm OR role_id='internal_buyer');

CREATE FUNCTION clear_buyer_inbound() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.inbound_confirm := false;
  RETURN NEW;
END $$;
CREATE TRIGGER clear_buyer_inbound BEFORE UPDATE OF deleted_at ON sys_user_role
  FOR EACH ROW WHEN (OLD.inbound_confirm AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION clear_buyer_inbound();

-- Use only this role's existing sample-list scope. The account grant never
-- becomes a role menu or an invitation/delegation entitlement.
CREATE FUNCTION buyer_inbound_menu(role_key text,enabled boolean,source_id text,target_id text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT role_key='internal_buyer' AND enabled AND source_id='sample:list:view' AND target_id='inbound:confirm'
    AND EXISTS (SELECT FROM senche.sys_menu WHERE id=source_id AND deleted_at IS NULL AND client_scope='both')
$$;

-- Preserve the different authentication checks in direct and shared installs.
-- Shared migrations re-create the authentication functions on a fresh install.
CREATE FUNCTION apply_buyer_inbound_grants() RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
DECLARE fn regprocedure; definition text;
  original text:='JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL';
  replacement text:='JOIN sys_menu m ON (m.id=rm.menu_id OR buyer_inbound_menu(r.id,ur.inbound_confirm,rm.menu_id,m.id)) AND m.deleted_at IS NULL';
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'senche.stage_sample_grants(text,text)'::regprocedure,
    'senche.stage_actor_v1(text,text,text)'::regprocedure,
    'senche.native_principal_v1(text,text,text,text)'::regprocedure,
    'senche.web_member_access(text,text,text,integer)'::regprocedure,
    'public.senche_mp_auth_v1(text,text,text,text,text,text,text,text,text)'::regprocedure
  ] LOOP
    definition:=pg_get_functiondef(fn);
    IF strpos(definition,replacement)>0 THEN CONTINUE; END IF;
    IF strpos(definition,original)=0 THEN RAISE EXCEPTION 'Unexpected grant query in %',fn; END IF;
    EXECUTE replace(definition,original,replacement);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION apply_buyer_inbound_grants() FROM PUBLIC;
SELECT apply_buyer_inbound_grants();
