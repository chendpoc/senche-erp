SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- One uploaded original and its cell mappings belong to one frozen workflow version.
CREATE TABLE wf_sample_template_source (
  workflow_version_id text PRIMARY KEY REFERENCES wf_definition_version(id),
  file_id text NOT NULL,
  sheets jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0)
);
REVOKE ALL ON wf_sample_template_source FROM PUBLIC;
