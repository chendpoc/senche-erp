INSERT INTO sys_dept (id, name) VALUES ('root', '样品间') ON CONFLICT (id) DO NOTHING;

INSERT INTO sys_role (id, name, data_scope) VALUES
  ('super_admin', '超级管理员', 'ALL'),
  ('warehouse_manager', '仓储主管', 'ALL'),
  ('warehouse_operator', '仓管员', 'DEPT_AND_CHILD'),
  ('internal_buyer', '内部买手', 'SELF'),
  ('auditor', '审核员', 'CUSTOM')
ON CONFLICT (id) DO NOTHING;

INSERT INTO sys_menu (id, parent_id, name, type, client_scope) VALUES
  ('warehouse', NULL, '仓库', 'directory', 'both'),
  ('sample.list', 'warehouse', '样品列表', 'menu', 'both'),
  ('sample.read', 'sample.list', '查看样品', 'action', 'both'),
  ('system', NULL, '系统管理', 'directory', 'web'),
  ('allowlist.manage', 'system', '登录白名单', 'menu', 'web'),
  ('rbac.manage', 'system', '角色权限', 'menu', 'web')
ON CONFLICT (id) DO NOTHING;

INSERT INTO sys_role_menu (id, role_id, menu_id)
SELECT 'super_admin/' || id, 'super_admin', id FROM sys_menu
ON CONFLICT (role_id, menu_id) DO NOTHING;

-- The bootstrap principal has no credential or WeChat identity until explicitly provisioned.
INSERT INTO sys_user (id, name, dept_id, status)
VALUES ('system-bootstrap', '初始管理员', 'root', 'disabled') ON CONFLICT (id) DO NOTHING;
INSERT INTO sys_user_role (id, user_id, role_id)
VALUES ('system-bootstrap/admin', 'system-bootstrap', 'super_admin') ON CONFLICT (user_id, role_id) DO NOTHING;
