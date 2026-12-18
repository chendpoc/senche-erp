SET LOCAL search_path=senche,pg_catalog,pg_temp;

-- Existing submissions with no receipt, inventory or workflow have not entered the selection process.
-- Admit them at the same node as a new submission; preserve their sample identity and material data.
LOCK TABLE biz_receipt_batch, biz_sample, biz_sample_unit, wf_instance IN SHARE ROW EXCLUSIVE MODE;
WITH admitted AS (
  INSERT INTO wf_instance(id,sample_id,definition_version_id,configured_flow,status,state,current_node_key)
  SELECT gen_random_uuid()::text,s.id,d.active_version_id,true,'active',
    '{"activeNodes":["N2_WAREHOUSE_IN"],"completedNodes":["N1_SUBMIT"]}','N2_WAREHOUSE_IN'
  FROM biz_sample s CROSS JOIN wf_definition d
  WHERE d.id='standard-sample-v21' AND d.state='active' AND d.deleted_at IS NULL
    AND s.status='pending' AND s.review_status='pending' AND s.archived_at IS NULL AND s.deleted_at IS NULL
    AND NOT EXISTS(SELECT FROM wf_instance i WHERE i.sample_id=s.id AND i.deleted_at IS NULL)
    AND NOT EXISTS(SELECT FROM biz_receipt_batch b WHERE b.sample_id=s.id)
    AND NOT EXISTS(SELECT FROM biz_sample_unit u WHERE u.sample_id=s.id AND u.deleted_at IS NULL)
  RETURNING id,sample_id,definition_version_id
), tasks AS (
  INSERT INTO wf_task(id,instance_id,node_id,assignee_role_id,status)
  SELECT gen_random_uuid()::text,id,'N2_WAREHOUSE_IN','warehouse_manager','active' FROM admitted
  RETURNING instance_id
), updated AS (
  UPDATE biz_sample s SET warehouse_status=coalesce(s.warehouse_status,s.status),status='N2_WAREHOUSE_IN',
    version=s.version+1,updated_at=now() FROM admitted a WHERE s.id=a.sample_id RETURNING s.id
)
INSERT INTO sys_audit_log(id,action,object_id,detail)
SELECT gen_random_uuid()::text,'workflow.meetingReturnUpgrade',a.sample_id,
  jsonb_build_object('instanceId',a.id,'toVersion',a.definition_version_id,'initialNode','N2_WAREHOUSE_IN')
FROM admitted a JOIN tasks t ON t.instance_id=a.id JOIN updated u ON u.id=a.sample_id;
