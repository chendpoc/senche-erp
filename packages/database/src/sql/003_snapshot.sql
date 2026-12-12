-- Preserve additional domain fields and stable ordering from the service contract.
ALTER TABLE sys_user
  ADD COLUMN service_fields jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN sort_order double precision NOT NULL DEFAULT 0;

ALTER TABLE sys_user_identity
  ADD COLUMN service_fields jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN sort_order double precision NOT NULL DEFAULT 0;

ALTER TABLE sys_mp_allowlist
  ADD COLUMN service_fields jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN sort_order double precision NOT NULL DEFAULT 0;

ALTER TABLE biz_category
  ADD COLUMN service_fields jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN sort_order double precision NOT NULL DEFAULT 0;

ALTER TABLE biz_shelf
  ADD COLUMN service_fields jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN sort_order double precision NOT NULL DEFAULT 0;

ALTER TABLE biz_sample
  ADD COLUMN service_fields jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN sort_order double precision NOT NULL DEFAULT 0;

ALTER TABLE biz_sample_unit
  ADD COLUMN service_fields jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN sort_order double precision NOT NULL DEFAULT 0;

ALTER TABLE biz_sample_attachment
  ADD COLUMN service_fields jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN sort_order double precision NOT NULL DEFAULT 0;

ALTER TABLE biz_sample_exception
  ADD COLUMN service_fields jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN sort_order double precision NOT NULL DEFAULT 0;

ALTER TABLE sys_audit_log
  ADD COLUMN service_fields jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN sort_order double precision NOT NULL DEFAULT 0;

CREATE INDEX biz_sample_unit_sample ON biz_sample_unit (sample_id);
CREATE INDEX biz_sample_attachment_sample ON biz_sample_attachment (sample_id);
CREATE INDEX biz_sample_exception_sample ON biz_sample_exception (sample_id);
CREATE INDEX sys_audit_log_sample ON sys_audit_log ((service_fields #>> '{attributes,sampleId}'));
CREATE INDEX sys_audit_log_object ON sys_audit_log (object_id);
CREATE INDEX sys_user_gateway_admin ON sys_user (sort_order, id)
  WHERE deleted_at IS NULL AND status = 'active' AND service_fields #>> '{attributes,role}' = 'admin';
