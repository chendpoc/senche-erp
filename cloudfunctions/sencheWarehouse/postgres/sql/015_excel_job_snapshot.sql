-- Retain the version and field bindings used to interpret a historical import receipt.
ALTER TABLE biz_excel_import_job ADD COLUMN template_snapshot jsonb;
