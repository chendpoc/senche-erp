-- New admissions may explicitly select this role. Existing admissions and role assignments keep their scope.
INSERT INTO sys_role(id,name,data_scope) VALUES ('external_buyer','外部买手','SELF');
INSERT INTO sys_role_menu(id,role_id,menu_id)
VALUES
  ('external_buyer/warehouse','external_buyer','warehouse'),
  ('external_buyer/sample:list:view','external_buyer','sample:list:view'),
  ('external_buyer/sample:record:create','external_buyer','sample:record:create');
