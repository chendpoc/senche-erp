DROP INDEX IF EXISTS wf_task_live_node;
CREATE INDEX wf_task_live_role ON wf_task(instance_id,node_id,assignee_role_id)
  WHERE status IN ('active','ready','needs_rework') AND deleted_at IS NULL;
