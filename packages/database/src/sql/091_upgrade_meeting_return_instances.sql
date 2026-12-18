SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Upgrade in-flight V2.1 instances without replacing their historical custom routes or form bindings.
-- The previously active version already has its successor from 089; older referenced versions get their own.
LOCK TABLE biz_sample, wf_instance, wf_definition, wf_definition_version,
  biz_excel_template, wf_sample_template_source IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE wf_definition_version DISABLE TRIGGER selection_check_publish;
ALTER TABLE wf_definition_version DISABLE TRIGGER selection_check_forms;
DO $migration$
DECLARE source wf_definition_version; published wf_definition_version; next_number integer; successor text; upgraded jsonb;
BEGIN
  SELECT v.* INTO STRICT published FROM wf_definition d JOIN wf_definition_version v ON v.id=d.active_version_id
    WHERE d.id='standard-sample-v21';
  FOR source IN SELECT v.* FROM wf_definition_version v
    WHERE v.definition_id=published.definition_id AND v.deleted_at IS NULL
      AND v.snapshot IS DISTINCT FROM selection_meeting_return_graph(v.snapshot)
      AND (v.number=published.number-1 OR EXISTS(
        SELECT FROM wf_instance i JOIN biz_sample s ON s.id=i.sample_id
        WHERE i.definition_version_id=v.id AND i.configured_flow AND i.status='active'
          AND i.deleted_at IS NULL AND s.deleted_at IS NULL AND s.archived_at IS NULL))
    ORDER BY v.number
  LOOP
    upgraded:=selection_meeting_return_graph(source.snapshot);
    IF source.number=published.number-1 AND upgraded=published.snapshot THEN
      successor:=published.id;
    ELSE
      SELECT coalesce(max(number),0)+1 INTO next_number FROM wf_definition_version WHERE definition_id=source.definition_id;
      successor:=source.definition_id||'/'||next_number;
      INSERT INTO wf_definition_version(id,definition_id,number,snapshot)
        VALUES(successor,source.definition_id,next_number,upgraded);
    END IF;

    INSERT INTO wf_sample_template_source(workflow_version_id,file_id,sheets,revision)
      SELECT successor,file_id,sheets,revision FROM wf_sample_template_source WHERE workflow_version_id=source.id
      ON CONFLICT (workflow_version_id) DO NOTHING;

    WITH moved AS (
      UPDATE wf_instance i SET definition_version_id=successor,version=i.version+1,updated_at=now()
      FROM biz_sample s WHERE i.sample_id=s.id AND i.definition_version_id=source.id AND i.configured_flow
        AND i.status='active' AND i.deleted_at IS NULL AND s.deleted_at IS NULL AND s.archived_at IS NULL
      RETURNING i.id,i.sample_id
    ), updated AS (
      UPDATE biz_sample s SET version=s.version+1,updated_at=now() FROM moved m WHERE s.id=m.sample_id RETURNING s.id
    )
    INSERT INTO sys_audit_log(id,action,object_id,detail)
      SELECT gen_random_uuid()::text,'workflow.meetingReturnUpgrade',m.sample_id,
        jsonb_build_object('instanceId',m.id,'fromVersion',source.id,'toVersion',successor)
      FROM moved m JOIN updated u ON u.id=m.sample_id;

    WITH moved AS (
      UPDATE biz_excel_template SET workflow_version_id=successor,version=version+1,updated_at=now()
        WHERE workflow_version_id=source.id AND deleted_at IS NULL RETURNING id
    )
    INSERT INTO sys_audit_log(id,action,object_id,detail)
      SELECT gen_random_uuid()::text,'excel.meetingReturnUpgrade',id,
        jsonb_build_object('fromVersion',source.id,'toVersion',successor) FROM moved;
  END LOOP;
END $migration$;
ALTER TABLE wf_definition_version ENABLE TRIGGER selection_check_forms;
ALTER TABLE wf_definition_version ENABLE TRIGGER selection_check_publish;
