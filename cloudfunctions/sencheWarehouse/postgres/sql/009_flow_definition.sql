ALTER TABLE wf_definition
  ADD COLUMN state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','active','archived')),
  ADD COLUMN active_version_id text REFERENCES wf_definition_version;
ALTER TABLE wf_form_schema
  ADD COLUMN state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','active','archived')),
  ADD COLUMN active_version_id text REFERENCES wf_form_version;

-- Published field identifiers retain one meaning across form versions and Excel templates.
CREATE TABLE wf_field_registry (
  field_key text PRIMARY KEY,
  storage_target text NOT NULL UNIQUE,
  excel_column_key text NOT NULL UNIQUE,
  type text NOT NULL
);
