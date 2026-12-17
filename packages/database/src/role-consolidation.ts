import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { transaction, type TransactionContext } from "./database.ts";
import { validateFlowTopology } from "./flow-definition.ts";
import {
  FlowError,
  formVersionIds,
  graphObject,
  parseForm,
  type FlowDefinition,
} from "./flow-fields.ts";

export const businessRoles = {
  external_buyer: "外部买手",
  internal_buyer: "内部买手",
  warehouse_manager: "内部管理员",
  super_admin: "程序员／开发者",
} as const;
const roleIds = Object.keys(businessRoles);
const presetId = "standard-sample-v1";
const legacyPresetVersion = presetId + "/1";
const consolidatedPresetVersion = presetId + "/four-roles";
const guardName = "sys_role_four_active_roles";

// A workflow responsibility is not a login role. Only the stock preset has
// an automatic replacement; custom role policies need an explicit owner.
const presetResponsibilities: Record<string, string[]> = {
  N2_WAREHOUSE_IN: ["warehouse_operator"],
  N3_SAMPLE_AUDIT: ["sample_manager"],
  N4_PRE_PRICING: ["pricing_food", "pricing_nonfood"],
  N5_PRODUCT_MEETING: ["executive_office"],
  N5_SELECTED_CONFIRM: ["warehouse_operator"],
  N6B_PRICING_BOM: ["pricing_food", "pricing_nonfood"],
  N6C_QC_AUDIT: ["quality_control"],
  N6D_DESIGN: ["product_design"],
  N6E_LOGISTICS: ["logistics"],
  N7_EXEC_OFFICE: ["executive_office"],
  N8_CEO_APPROVE: ["chief_executive"],
  N9_QC_SEAL: ["quality_control"],
  N9_OA_SYNC: ["warehouse_operator"],
};
const sensitiveSteps = {
  N6B_PRICING_BOM: {
    key: "pricingReviewer",
    permission: "workflow:node:submit",
  },
  N6C_QC_AUDIT: { key: "qualityReviewer", permission: "workflow:node:submit" },
  N8_CEO_APPROVE: { key: "orderApprover", permission: "workflow:node:approve" },
} as const;
export type ConfirmedAssignees = Record<
  (typeof sensitiveSteps)[keyof typeof sensitiveSteps]["key"],
  string
>;
type JsonRecord = Record<string, unknown>;
function record(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}
function graphRoleRefs(value: unknown): string[] {
  const nodes = record(value).nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes.flatMap((item) => {
    const n = record(item);
    const a = record(n.assignee_policy);
    return [
      ...(a.kind === "role" || a.kind === "category_role"
        ? [a.id, ...Object.values(record(a.routes))]
        : []),
      ...Object.keys(record(n.role_permissions)),
      ...(Array.isArray(n.form_bindings)
        ? n.form_bindings.map((b) => record(b).role_id)
        : []),
    ].filter((id): id is string => typeof id === "string");
  });
}
function sharedCriticalQueue(graph: unknown, definitionId?: string) {
  const nodes = record(graph).nodes;
  if (!Array.isArray(nodes)) return false;
  return nodes.some((item) => {
    const n = record(item),
      policy = record(n.assignee_policy);
    // V2.1 explicitly assigns the protected review steps to the business administrator.
    // The legacy preset, custom flows and category routes still require individual review.
    if (
      definitionId === "standard-sample-v21" &&
      policy.kind === "role" &&
      policy.id === "warehouse_manager"
    ) return false;
    return (
      typeof n.node_key === "string" &&
      Object.hasOwn(sensitiveSteps, n.node_key) &&
      (policy.kind === "role" || policy.kind === "category_role") &&
      [policy.id, ...Object.values(record(policy.routes))].includes(
        "warehouse_manager",
      )
    );
  });
}
async function confirmedAssignees(tx: TransactionContext, input: unknown) {
  const values = record(input);
  const specs = Object.values(sensitiveSteps);
  if (
    Object.keys(values).length !== specs.length ||
    specs.some(
      ({ key }) =>
        typeof values[key] !== "string" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,159}$/.test(values[key] as string),
    )
  )
    return;
  for (const { key, permission } of specs) {
    const r = await tx.query(
      `SELECT 1 FROM sys_user u
      JOIN sys_user_role ur ON ur.user_id=u.id AND ur.role_id='warehouse_manager' AND ur.deleted_at IS NULL
      JOIN sys_role role ON role.id=ur.role_id AND role.deleted_at IS NULL
      JOIN sys_role_menu rm ON rm.role_id=role.id AND rm.menu_id=$2 AND rm.deleted_at IS NULL
      JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL AND m.client_scope IN ('both','web')
      WHERE u.id=$1 AND u.status='active' AND u.deleted_at IS NULL`,
      [values[key], permission],
    );
    if (!r.rowCount) return;
  }
  return values as ConfirmedAssignees;
}

function remapStandardPreset(
  input: unknown,
  assignees: ConfirmedAssignees,
): FlowDefinition {
  const parsed = graphObject.parse(input);
  for (const node of parsed.nodes) {
    const known = presetResponsibilities[node.node_key] ?? [];
    const a = node.assignee_policy;
    const references =
      a.kind === "role" || a.kind === "category_role"
        ? [a.id, ...Object.values(a.routes ?? {})].filter(
            (id): id is string => typeof id === "string",
          )
        : [];
    if (references.length && references.every((id) => known.includes(id))) {
      const step = sensitiveSteps[node.node_key as keyof typeof sensitiveSteps];
      node.assignee_policy = step
        ? { kind: "user", id: assignees[step.key] }
        : { kind: "role", id: "warehouse_manager" };
    }
    // Preserve the seed's blind-review masks; do not combine custom write grants.
    for (const key of known) {
      const mask = node.role_permissions?.[key];
      if (!mask || !Object.values(mask).every((mode) => mode === "hidden"))
        continue;
      node.role_permissions!.warehouse_manager = {
        ...node.role_permissions!.warehouse_manager,
        ...mask,
      };
      delete node.role_permissions![key];
    }
    for (const f of node.form_bindings ?? []) {
      if (known.includes(f.role_id)) f.role_id = "warehouse_manager";
    }
  }
  if (
    graphRoleRefs(parsed).some((id) => !roleIds.includes(id)) ||
    sharedCriticalQueue(parsed)
  ) {
    throw new Error("ROLE_CONSOLIDATION_CUSTOM_PRESET_REQUIRES_REVIEW");
  }
  return parsed;
}

type WorkflowRecord = {
  id: string;
  draft: unknown;
  state: string;
  version_id: string | null;
  snapshot: unknown;
};
type Report = {
  workspace: string;
  outcome: "ready" | "blocked" | "applied" | "already_applied";
  roles: string[];
  retiringRoles: string[];
  retiringMemberships: number;
  reissueInvites: number;
  repinTemplates: number;
  republishStandardPreset: boolean;
  blockers: Record<string, number>;
};
async function count(
  tx: TransactionContext,
  sql: string,
  args: unknown[] = [],
) {
  const result = await tx.query<{ n: number }>(sql, args);
  return result.rows[0].n;
}
async function validatePreset(tx: TransactionContext, graph: FlowDefinition) {
  const ids = [...new Set(graph.nodes.flatMap(formVersionIds))];
  const forms = await tx.query<{ id: string; snapshot: unknown }>(
    "SELECT id,snapshot FROM wf_form_version WHERE id=ANY($1::text[]) AND deleted_at IS NULL",
    [ids],
  );
  validateFlowTopology(
    graph,
    new Map(forms.rows.map((row) => [row.id, parseForm(row.snapshot)])),
  );
}

export function consolidateRoles(
  pool: Pool,
  options: { workspace: string; apply?: boolean; assignees?: unknown },
): Promise<Report> {
  return transaction(pool, async (tx) => {
    if (options.apply) {
      await tx.query("SET LOCAL lock_timeout='5s'");
      await tx.query("SELECT pg_advisory_xact_lock(812234091)");
      await tx.query(`LOCK TABLE sys_role,sys_role_menu,sys_user,sys_user_role,sys_mp_allowlist,
        sys_mp_allowlist_role,member_invite,wf_definition,wf_definition_version,wf_form_version,
        wf_instance,biz_excel_template,biz_excel_import_job IN SHARE ROW EXCLUSIVE MODE`);
    } else
      await tx.query(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      );
    const { rows: binding } = await tx.query<{ workspace_id: string }>(
      "SELECT workspace_id FROM gateway_workspace WHERE singleton",
    );
    if (binding.length !== 1 || binding[0].workspace_id !== options.workspace) {
      throw new Error("ROLE_CONSOLIDATION_WRONG_WORKSPACE");
    }
    const { rows: roles } = await tx.query<{ id: string; name: string }>(
      "SELECT id,name FROM sys_role WHERE deleted_at IS NULL ORDER BY id",
    );
    const active = roles.map((r) => r.id);
    const retiring = active.filter((id) => !roleIds.includes(id));
    const report: Report = {
      workspace: options.workspace,
      outcome: "ready",
      roles: roleIds,
      retiringRoles: retiring,
      retiringMemberships: 0,
      reissueInvites: 0,
      repinTemplates: 0,
      republishStandardPreset: false,
      blockers: {},
    };
    const add = (reason: string, n: number) => {
      if (n) report.blockers[reason] = n;
    };
    add(
      "missingCanonicalRoles",
      roleIds.filter((id) => !active.includes(id)).length,
    );
    const guard = await count(
      tx,
      "SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid='senche.sys_role'::regclass AND conname=$1 AND convalidated",
      [guardName],
    );
    if (guard && !retiring.length && !Object.keys(report.blockers).length) {
      report.outcome = "already_applied";
      return report;
    }
    report.retiringMemberships = await count(
      tx,
      `SELECT count(*)::int AS n FROM sys_user_role ur
      JOIN sys_user u ON u.id=ur.user_id AND u.deleted_at IS NULL
      WHERE ur.deleted_at IS NULL AND NOT(ur.role_id=ANY($1::text[]))`,
      [roleIds],
    );
    add(
      "accountsWithoutCanonicalRole",
      await count(
        tx,
        `SELECT count(*)::int AS n FROM sys_user u
      WHERE u.deleted_at IS NULL
        AND EXISTS(SELECT FROM sys_user_role r WHERE r.user_id=u.id AND r.deleted_at IS NULL AND NOT(r.role_id=ANY($1::text[])))
        AND NOT EXISTS(SELECT FROM sys_user_role r JOIN sys_role s ON s.id=r.role_id AND s.deleted_at IS NULL
          WHERE r.user_id=u.id AND r.deleted_at IS NULL AND r.role_id=ANY($1::text[]))`,
        [roleIds],
      ),
    );
    add(
      "activeAllowlistEntriesWithLegacyRole",
      await count(
        tx,
        `SELECT count(DISTINCT a.id)::int AS n FROM sys_mp_allowlist a
      JOIN sys_mp_allowlist_role ar ON ar.allowlist_id=a.id AND ar.deleted_at IS NULL
      WHERE a.active AND a.deleted_at IS NULL AND (a.expires_at IS NULL OR a.expires_at>now())
        AND NOT(ar.role_id=ANY($1::text[]))`,
        [roleIds],
      ),
    );
    report.reissueInvites = await count(
      tx,
      `SELECT count(*)::int AS n FROM member_invite i
      WHERE i.revoked_at IS NULL AND i.expires_at>now() AND i.used<i.max_uses AND NOT(i.roles <@ $1::text[])`,
      [roleIds],
    );
    add("pendingInvitesWithLegacyRole", report.reissueInvites);

    const { rows: workflows } =
      await tx.query<WorkflowRecord>(`SELECT d.id,d.draft,d.state,d.active_version_id AS version_id,v.snapshot
      FROM wf_definition d LEFT JOIN wf_definition_version v ON v.id=d.active_version_id AND v.deleted_at IS NULL
      WHERE d.deleted_at IS NULL AND d.state<>'archived' AND (jsonb_typeof(d.draft->'nodes')='array' OR jsonb_typeof(v.snapshot->'nodes')='array')`);
    const obsolete = (graph: unknown) =>
      graphRoleRefs(graph).some((id) => !roleIds.includes(id));
    const preset = workflows.find(
      (w) =>
        w.id === presetId &&
        w.version_id === legacyPresetVersion &&
        obsolete(w.snapshot),
    );
    let replacement:
      { published: FlowDefinition; draft: FlowDefinition } | undefined;
    if (preset) {
      const confirmed = await confirmedAssignees(tx, options.assignees);
      if (!confirmed) add("missingOrInvalidNamedAssignees", 1);
      else
        try {
          replacement = {
            published: remapStandardPreset(preset.snapshot, confirmed),
            draft: remapStandardPreset(preset.draft, confirmed),
          };
          await validatePreset(tx, replacement.published);
          report.republishStandardPreset = true;
        } catch (e) {
          if (
            !(e instanceof Error) ||
            (!(e instanceof FlowError) &&
              !e.message.startsWith("ROLE_CONSOLIDATION_") &&
              e.name !== "ZodError")
          )
            throw e;
          replacement = undefined;
          add("standardPresetNeedsReview", 1);
        }
    }
    add(
      "customWorkflowsWithLegacyRole",
      workflows.filter(
        (w) => w !== preset && (obsolete(w.draft) || obsolete(w.snapshot)),
      ).length,
    );
    add(
      "workflowsWithSharedCriticalQueue",
      workflows.filter(
        (w) =>
          w !== preset &&
          (sharedCriticalQueue(w.draft, w.id) || sharedCriticalQueue(w.snapshot, w.id)),
      ).length,
    );
    // Never rewrite the frozen definition of a sample already being processed.
    const { rows: inflight } = await tx.query<{
      snapshot: unknown;
      n: number;
    }>(`
      SELECT v.snapshot,count(*)::int AS n FROM wf_instance i
      JOIN wf_definition_version v ON v.id=i.definition_version_id
      WHERE i.deleted_at IS NULL AND (i.status IN ('active','in_progress','running')
        OR EXISTS(SELECT FROM wf_task t WHERE t.instance_id=i.id AND t.deleted_at IS NULL
          AND t.status IN ('active','pending','open','ready','needs_rework')))
      GROUP BY v.id`);
    add(
      "inFlightWorkflowsWithLegacyRole",
      inflight
        .filter((x) => obsolete(x.snapshot))
        .reduce((sum, x) => sum + x.n, 0),
    );
    const { rows: templates } = await tx.query<{
      version_id: string;
      snapshot: unknown;
      n: number;
    }>(`
      SELECT v.id AS version_id,v.snapshot,count(*)::int AS n FROM biz_excel_template t
      JOIN wf_definition_version v ON v.id=t.workflow_version_id
      WHERE t.deleted_at IS NULL GROUP BY v.id`);
    report.repinTemplates = replacement
      ? (templates.find((t) => t.version_id === legacyPresetVersion)?.n ?? 0)
      : 0;
    add(
      "customExcelTemplatesWithLegacyRole",
      templates
        .filter(
          (t) =>
            obsolete(t.snapshot) &&
            !(preset && t.version_id === legacyPresetVersion),
        )
        .reduce((sum, x) => sum + x.n, 0),
    );
    if (report.repinTemplates)
      add(
        "pendingExcelImports",
        await count(
          tx,
          `SELECT count(*)::int AS n
      FROM biz_excel_import_job j JOIN biz_excel_template t ON t.id=j.template_id
      WHERE j.deleted_at IS NULL AND j.status IN ('validated','pending','processing','ready','preview','previewed','committing')
        AND t.deleted_at IS NULL AND t.workflow_version_id=$1`,
          [legacyPresetVersion],
        ),
      );
    if (Object.keys(report.blockers).length) {
      report.outcome = "blocked";
      return report;
    }
    if (!options.apply) return report;

    if (replacement) {
      await tx.query(
        `INSERT INTO wf_definition_version(id,definition_id,number,snapshot)
        SELECT $1,$2,coalesce(max(number),0)+1,$3::jsonb FROM wf_definition_version WHERE definition_id=$2`,
        [
          consolidatedPresetVersion,
          presetId,
          JSON.stringify(replacement.published),
        ],
      );
      await tx.query(
        `UPDATE wf_definition SET active_version_id=$1,draft=$3::jsonb,version=version+1,updated_at=now() WHERE id=$2`,
        [
          consolidatedPresetVersion,
          presetId,
          JSON.stringify(replacement.draft),
        ],
      );
      await tx.query(
        `UPDATE biz_excel_template SET workflow_version_id=$1,version=version+1,updated_at=now()
        WHERE workflow_version_id=$2 AND deleted_at IS NULL`,
        [consolidatedPresetVersion, legacyPresetVersion],
      );
    }
    // Members already have a canonical role. Keep identities, user IDs, original
    // membership rows and per-account inbound grant on internal_buyer.
    const affected = await tx.query<{ user_id: string }>(
      `
      UPDATE sys_user_role SET deleted_at=now(),version=version+1,updated_at=now()
      WHERE deleted_at IS NULL AND NOT(role_id=ANY($1::text[])) RETURNING user_id`,
      [roleIds],
    );
    const users = [...new Set(affected.rows.map((r) => r.user_id))];
    await tx.query(
      `UPDATE sys_user SET token_version=token_version+1,version=version+1,updated_at=now()
      WHERE id=ANY($1::text[]) AND deleted_at IS NULL`,
      [users],
    );
    await tx.query(
      `UPDATE sys_user_access_token SET revoked_at=now(),version=version+1,updated_at=now()
      WHERE user_id=ANY($1::text[]) AND revoked_at IS NULL AND deleted_at IS NULL`,
      [users],
    );
    await tx.query(
      `UPDATE sys_role SET deleted_at=now(),version=version+1,updated_at=now()
      WHERE deleted_at IS NULL AND NOT(id=ANY($1::text[]))`,
      [roleIds],
    );
    for (const [id, name] of Object.entries(businessRoles)) {
      await tx.query(
        "UPDATE sys_role SET name=$2,version=version+1,updated_at=now() WHERE id=$1 AND name<>$2",
        [id, name],
      );
    }
    if (!guard)
      await tx.query(`ALTER TABLE sys_role ADD CONSTRAINT sys_role_four_active_roles
      CHECK ((deleted_at IS NULL) = (id IN ('external_buyer','internal_buyer','warehouse_manager','super_admin')))`);
    await tx.query(
      `INSERT INTO sys_audit_log(id,action,object_id,detail)
      VALUES($1,'rbac.roles.consolidate',$2,$3::jsonb)`,
      [
        randomUUID(),
        options.workspace,
        JSON.stringify({
          retiredRoles: retiring,
          affectedAccounts: users.length,
          workflowVersion: replacement ? consolidatedPresetVersion : null,
        }),
      ],
    );
    report.outcome = "applied";
    return report;
  });
}
