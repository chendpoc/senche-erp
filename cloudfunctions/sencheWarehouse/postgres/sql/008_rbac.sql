INSERT INTO sys_menu (id, parent_id, name, type, client_scope) VALUES
 ('sample:list:view','warehouse','查看样品','menu','both'),
 ('sample:record:create','sample:list:view','提报样品','action','both'),
 ('sample:record:supplement','sample:list:view','补录样品','action','both'),
 ('sample:record:update','sample:list:view','更新样品','action','both'),
 ('sample:record:delete','sample:list:view','归档样品','action','both'),
 ('sample:export:xlsx','sample:list:view','导出台账','action','both'),
 ('sample:import:xlsx','sample:list:view','导入台账','action','both'),
 ('workflow:def:manage','warehouse','管理流程','menu','web'),
 ('workflow:def:publish','workflow:def:manage','发布流程','action','web'),
 ('workflow:node:submit','warehouse','办理节点','action','both'),
 ('workflow:node:approve','warehouse','审核节点','action','both'),
 ('warehouse:category:manage','warehouse','管理分类','menu','both'),
 ('warehouse:shelf:manage','warehouse','管理货架','menu','both'),
 ('mp:allowlist:view','system','查看名单','menu','web'),
 ('mp:allowlist:manage','mp:allowlist:view','维护名单','action','web'),
 ('sys:user:manage','system','管理人员和部门','menu','web'),
 ('sys:role:manage','system','管理角色','menu','web'),
 ('sys:menu:manage','system','管理菜单','menu','web')
ON CONFLICT (id) DO NOTHING;

INSERT INTO sys_role_menu (id,role_id,menu_id)
SELECT r.id || '/' || m.id,r.id,m.id FROM sys_role r CROSS JOIN sys_menu m
WHERE r.id='super_admin'
   OR (r.id='warehouse_manager' AND m.id IN (
     'warehouse','system','sample:list:view','sample:record:create','sample:record:supplement','sample:record:update',
     'sample:record:delete','sample:export:xlsx','sample:import:xlsx','workflow:def:manage','workflow:def:publish',
     'workflow:node:submit','workflow:node:approve','warehouse:category:manage','warehouse:shelf:manage',
     'mp:allowlist:view','mp:allowlist:manage'))
   OR (r.id='warehouse_operator' AND m.id IN (
     'warehouse','sample:list:view','sample:record:update','sample:record:supplement','workflow:node:submit','warehouse:shelf:manage'))
   OR (r.id='internal_buyer' AND m.id IN ('warehouse','sample:list:view','sample:record:create',
     'sample:record:supplement','sample:record:update','workflow:node:submit'))
   OR (r.id='auditor' AND m.id IN ('warehouse','sample:list:view','sample:export:xlsx','workflow:node:approve'))
ON CONFLICT (role_id,menu_id) DO NOTHING;

CREATE INDEX rbac_user_active_roles ON sys_user_role(user_id,role_id) WHERE deleted_at IS NULL;
CREATE INDEX rbac_role_active_menus ON sys_role_menu(role_id,menu_id) WHERE deleted_at IS NULL;
CREATE INDEX rbac_active_dept_children ON sys_dept(parent_id) WHERE deleted_at IS NULL;
CREATE INDEX rbac_user_department ON sys_user(dept_id) WHERE deleted_at IS NULL;
CREATE INDEX rbac_sample_submitter ON biz_sample((extra_data->>'submitterId')) WHERE deleted_at IS NULL;

-- Preserve the owner during a deliberate WeChat unbind or phone change.
ALTER TABLE sys_mp_allowlist ADD COLUMN reserved_user_id text REFERENCES sys_user;
CREATE UNIQUE INDEX sys_mp_reserved_user ON sys_mp_allowlist(reserved_user_id)
  WHERE reserved_user_id IS NOT NULL AND deleted_at IS NULL;
