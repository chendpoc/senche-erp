// The dedicated demo requires the warehouse owner's individual approval in addition
// to a role grant. Production workspaces retain the normal role/data-scope policy.
export const approvedDemoWorkspaceId = '65bfcd63b4754c74';
export const effective = `FROM sys_user u JOIN sys_user_role ur ON ur.user_id=u.id AND ur.deleted_at IS NULL
 JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
 JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
 JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL
 WHERE u.id=$1 AND u.status='active' AND u.deleted_at IS NULL AND m.client_scope IN ('both',$2)
 AND (m.id <> 'sample:export:xlsx' OR u.service_fields #> '{attributes,sampleExport}' = 'true'::jsonb
 OR NOT EXISTS (SELECT 1 FROM gateway_workspace gw WHERE gw.singleton AND gw.workspace_id IN ('${approvedDemoWorkspaceId}', 'c6cdd4ea81daaa32', '3dcb4208a93909f4', 'a5aa78e211f95189')))`;

// Only a role that grants the current operation contributes its data scope.
const sampleSql = `WITH RECURSIVE grants AS (SELECT r.id,r.data_scope,u.dept_id ${effective} AND m.id=$3),
 departments AS (SELECT d.id FROM sys_dept d JOIN grants g ON g.dept_id=d.id
   WHERE g.data_scope='DEPT_AND_CHILD' AND d.deleted_at IS NULL
   UNION SELECT d.id FROM sys_dept d JOIN departments p ON d.parent_id=p.id WHERE d.deleted_at IS NULL)
 SELECT s.id,s.name,s.code,s.status,s.owner_id,s.category_id,s.supplier,s.brand,s.delivery_mode,s.extra_data,s.version,s.created_at,s.updated_at
 FROM biz_sample s LEFT JOIN sys_user owner ON owner.id=s.owner_id AND owner.deleted_at IS NULL
 WHERE s.deleted_at IS NULL AND (
 EXISTS (SELECT 1 FROM grants WHERE data_scope='ALL')
 OR (EXISTS(SELECT 1 FROM grants WHERE data_scope='SELF') AND
     (s.owner_id=$1 OR s.extra_data->>'submitterId'=$1 OR EXISTS (
       SELECT 1 FROM wf_instance i JOIN wf_task t ON t.instance_id=i.id
       WHERE i.sample_id=s.id AND (t.assignee_user_id=$1 OR (t.assignee_user_id IS NULL AND t.assignee_role_id IN (SELECT id FROM grants WHERE data_scope='SELF')))
       AND t.status IN ('active','pending','open','ready','needs_rework')
       AND i.status IN ('active','in_progress','running') AND i.deleted_at IS NULL AND t.deleted_at IS NULL)))
 OR owner.dept_id IN (SELECT dept_id FROM grants WHERE data_scope='DEPT') OR owner.dept_id IN (SELECT id FROM departments)
 OR EXISTS (SELECT 1 FROM grants g JOIN sys_role_data_scope ds ON ds.role_id=g.id AND ds.deleted_at IS NULL
     WHERE g.data_scope='CUSTOM' AND (ds.dept_id=owner.dept_id
       OR EXISTS (SELECT 1 FROM gateway_workspace gw WHERE gw.singleton AND gw.workspace_id=ds.workspace_id)
       OR EXISTS (SELECT 1 FROM biz_category c WHERE c.id=s.category_id AND c.id=ds.category_id AND c.deleted_at IS NULL)
       OR EXISTS (
       SELECT 1 FROM biz_sample_unit unit JOIN biz_shelf shelf ON shelf.id=unit.shelf_id AND shelf.deleted_at IS NULL WHERE unit.sample_id=s.id AND unit.shelf_id=ds.shelf_id AND unit.deleted_at IS NULL))))`;

export function applyDataScope(actor: { userId: string; clientScope: string }, permission: string) {
  return { sql: sampleSql, parameters: [actor.userId, actor.clientScope, permission] };
}
