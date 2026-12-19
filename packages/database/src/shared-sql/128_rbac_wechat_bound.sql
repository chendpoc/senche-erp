-- Expose whether a member has an active WeChat binding so the admin console can
-- enable or disable invite/unbind actions for the right rows.
DO $migration$
DECLARE listing text:=pg_get_functiondef('senche.stage_rbac_rows(text)'::regprocedure);
BEGIN
  listing:=replace(listing,'username,dept_id,phone_masked,',
    'username,dept_id,phone_masked,EXISTS(SELECT FROM sys_user_identity WHERE user_id=s.id AND provider=''wechat_openid_sha256'' AND deleted_at IS NULL) AS wechat_bound,');
  IF strpos(listing,'AS wechat_bound')=0 THEN RAISE EXCEPTION 'Unexpected RBAC listing definition'; END IF;
  EXECUTE listing;
END $migration$;
