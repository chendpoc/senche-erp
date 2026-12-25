-- Run only during the initial write freeze. A post-write recovery needs reconciliation.
BEGIN;
SET LOCAL search_path=senche,pg_catalog,pg_temp;
SELECT pg_advisory_xact_lock(78401103);
SELECT pg_advisory_xact_lock(78401109);
LOCK TABLE biz_sample,biz_sample_unit,dossier_template,dossier_state,dossier_event,dossier_record,
  sys_audit_log,dossier_cutover_checkpoint IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE cp dossier_cutover_checkpoint;
BEGIN
  SELECT * INTO STRICT cp FROM dossier_cutover_checkpoint;
  IF NOT EXISTS(SELECT FROM dossier_state WHERE enabled AND roster=0)
     OR EXISTS(SELECT FROM dossier_event)
     OR EXISTS(SELECT FROM dossier_record WHERE revision<>1)
     OR cp.audit_count<>(SELECT count(*) FROM sys_audit_log)
     OR cp.samples IS DISTINCT FROM (SELECT jsonb_object_agg(id,xmin::text) FROM biz_sample)
     OR cp.units IS DISTINCT FROM (SELECT jsonb_object_agg(id,xmin::text) FROM biz_sample_unit)
  THEN RAISE EXCEPTION 'Writes detected; reconcile before rollback'; END IF;
  UPDATE dossier_state SET enabled=false;
  DELETE FROM dossier_record;
  DELETE FROM dossier_template WHERE revision>cp.base_template AND author IS NULL;
END $$;
DROP TABLE dossier_cutover_checkpoint;
COMMIT;
