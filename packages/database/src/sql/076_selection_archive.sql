SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- The transition and archive must commit together in both runtime writers.
CREATE FUNCTION selection_archive_eliminated() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,senche,pg_temp AS $$
BEGIN
  IF EXISTS(SELECT FROM wf_definition_version WHERE id=NEW.definition_version_id
    AND definition_id='standard-sample-v21') THEN
    UPDATE biz_sample SET archived_at=now() WHERE id=NEW.sample_id AND archived_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER selection_archive_eliminated AFTER UPDATE OF current_node_key ON wf_instance
  FOR EACH ROW WHEN (NEW.configured_flow AND NEW.deleted_at IS NULL AND NEW.current_node_key='END_ELIMINATED'
    AND NEW.current_node_key IS DISTINCT FROM OLD.current_node_key)
  EXECUTE FUNCTION selection_archive_eliminated();
