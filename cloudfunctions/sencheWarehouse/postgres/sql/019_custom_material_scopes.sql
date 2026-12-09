-- Each database is bound to a single workspace. A persisted warehouse selector
-- must reference that binding, including when roles are edited through SQL.
ALTER TABLE gateway_workspace ADD UNIQUE (workspace_id);
-- PostgreSQL may suffix the generated constraint name. Resolve the exact
-- pre-expansion selector check instead of depending on that generated name.
DO $scope$
DECLARE selector_check name;
BEGIN
  SELECT conname INTO STRICT selector_check FROM pg_constraint
    WHERE conrelid='sys_role_data_scope'::regclass AND contype='c'
      AND pg_get_constraintdef(oid)='CHECK ((num_nonnulls(dept_id, shelf_id) = 1))';
  EXECUTE format('ALTER TABLE sys_role_data_scope DROP CONSTRAINT %I',selector_check);
END
$scope$;
ALTER TABLE sys_role_data_scope
  ADD COLUMN category_id text REFERENCES biz_category,
  ADD COLUMN workspace_id text REFERENCES gateway_workspace(workspace_id),
  ADD CHECK (num_nonnulls(dept_id, shelf_id, category_id, workspace_id) = 1);
CREATE UNIQUE INDEX rbac_active_category_scope ON sys_role_data_scope(role_id,category_id)
  WHERE category_id IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX rbac_active_workspace_scope ON sys_role_data_scope(role_id,workspace_id)
  WHERE workspace_id IS NOT NULL AND deleted_at IS NULL;
