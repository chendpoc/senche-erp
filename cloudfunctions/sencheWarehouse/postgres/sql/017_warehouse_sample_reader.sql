-- Administrators can add this read grant alongside a buyer role in the allowlist form.
-- Leave existing user roles and phone reservations untouched.
INSERT INTO sys_role(id,name,data_scope) VALUES ('warehouse_sample_reader','同仓样品查看（只读）','ALL');
INSERT INTO sys_role_menu(id,role_id,menu_id)
VALUES ('warehouse_sample_reader/sample:list:view','warehouse_sample_reader','sample:list:view');
