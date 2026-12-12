ALTER TABLE biz_excel_import_job ADD COLUMN template_version integer,
  ADD COLUMN node_key text, ADD COLUMN receipt_file_id text, ADD COLUMN summary jsonb NOT NULL DEFAULT '{}';
CREATE INDEX excel_jobs_by_actor ON biz_excel_import_job(actor_id,created_at DESC);
CREATE SEQUENCE excel_sample_code;
INSERT INTO sys_menu(id,parent_id,name,type,client_scope) VALUES
 ('excel:template:download','sample:list:view','下载业务填报模板','action','both');

INSERT INTO sys_role_menu(id,role_id,menu_id)
SELECT 'excel/'||r.id||'/'||m.id,r.id,m.id FROM sys_role r CROSS JOIN sys_menu m
WHERE r.id IN ('super_admin','warehouse_manager','internal_buyer','labor_buyer','pricing_food','pricing_nonfood','warehouse_operator',
 'sample_manager','quality_control','product_design','logistics','executive_office')
AND m.id IN ('excel:template:download','sample:import:xlsx')
ON CONFLICT(role_id,menu_id) DO NOTHING;
