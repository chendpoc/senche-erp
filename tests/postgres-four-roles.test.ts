import assert from "node:assert/strict";
import test from "node:test";
import { migrate } from "../packages/database/src/migrate.ts";
import {
  businessRoles,
  consolidateRoles,
} from "../packages/database/src/role-consolidation.ts";
import { withIsolatedPg } from "./helpers/postgres.ts";

import type { Pool } from "pg";
import { resolveAssignment } from "../packages/database/src/flow-runtime/activation.ts";

const assignees = {
  pricingReviewer: "admin-a",
  qualityReviewer: "admin-a",
  orderApprover: "admin-b",
};
async function reviewers(pool: Pool) {
  await pool.query(`INSERT INTO senche.sys_user(id,name,status) VALUES('admin-a','Admin A','active'),('admin-b','Admin B','active');
   INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES('binding-a','admin-a','warehouse_manager'),('binding-b','admin-b','warehouse_manager');`);
}
const workspace = "12345678abcdef00";
const oldVersion = "standard-sample-v1/1";
const nextVersion = "standard-sample-v1/four-roles";
const skip = !process.env.PG_TEST_URL;

test(
  "Four roles: check is read-only, consolidates the stock catalog and preserves frozen history",
  { skip },
  () =>
    withIsolatedPg(async (pool) => {
      await migrate(pool);
      await pool.query(
        "INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)",
        [workspace],
      );
      const snapshot = async () =>
        (
          await pool.query(
            "SELECT snapshot FROM senche.wf_definition_version WHERE id=$1",
            [oldVersion],
          )
        ).rows[0].snapshot;
      const before = await snapshot();
      const legacyCount = Number(
        (
          await pool.query(
            "SELECT count(*) FROM senche.sys_role WHERE deleted_at IS NULL",
          )
        ).rows[0].count,
      );
      assert(legacyCount > 4);
      await assert.rejects(
        consolidateRoles(pool, { workspace: "wrong", apply: true }),
        /WRONG_WORKSPACE/,
      );
      const blockedNamed = await consolidateRoles(pool, {
        workspace,
        apply: true,
      });
      assert.equal(blockedNamed.outcome, "blocked");
      assert.equal(blockedNamed.blockers.missingOrInvalidNamedAssignees, 1);
      await reviewers(pool);
      const invalidNamed = await consolidateRoles(pool, {
        workspace,
        assignees: { ...assignees, orderApprover: "system-bootstrap" },
      });
      assert.equal(invalidNamed.blockers.missingOrInvalidNamedAssignees, 1);
      const check = await consolidateRoles(pool, { workspace, assignees });
      assert.equal(check.outcome, "ready", JSON.stringify(check.blockers));
      assert.equal(check.republishStandardPreset, true);
      assert(check.repinTemplates > 0);
      assert.deepEqual(await snapshot(), before);
      assert.equal(
        (
          await pool.query(
            "SELECT active_version_id FROM senche.wf_definition WHERE id='standard-sample-v1'",
          )
        ).rows[0].active_version_id,
        oldVersion,
      );
      const applied = await consolidateRoles(pool, {
        workspace,
        assignees,
        apply: true,
      });
      assert.equal(applied.outcome, "applied");
      const actual = Object.fromEntries(
        (
          await pool.query(
            "SELECT id,name FROM senche.sys_role WHERE deleted_at IS NULL",
          )
        ).rows.map((r) => [r.id, r.name]),
      );
      assert.deepEqual(actual, businessRoles);
      const invites = await pool.query(
        `UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'`,
      );
      assert.equal(invites.rowCount, 1);
      const grantable = (
        await pool.query(
          `SELECT id FROM senche.invite_grantable_roles('system-bootstrap') ORDER BY id`,
        )
      ).rows.map((r) => r.id);
      assert.deepEqual(grantable, Object.keys(businessRoles).sort());
      assert.deepEqual(await snapshot(), before);
      const next = (
        await pool.query(
          "SELECT snapshot FROM senche.wf_definition_version WHERE id=$1",
          [nextVersion],
        )
      ).rows[0].snapshot;
      assert.deepEqual(next.transitions, before.transitions);
      assert.deepEqual(
        next.nodes.find(
          (n: { node_key: string }) => n.node_key === "N6B_PRICING_BOM",
        ).role_permissions,
        {
          warehouse_manager: {
            owner_id: "hidden",
            owner_name: "hidden",
            buyer_phone: "hidden",
          },
        },
      );
      assert.equal(
        next.nodes.find(
          (n: { node_key: string }) => n.node_key === "N4_PRE_PRICING",
        ).assignee_policy.id,
        "warehouse_manager",
      );
      const qc = next.nodes.find(
        (n: { node_key: string }) => n.node_key === "N6C_QC_AUDIT",
      );
      assert.deepEqual(qc.assignee_policy, { kind: "user", id: "admin-a" });
      assert.deepEqual(
        next.nodes.find(
          (n: { node_key: string }) => n.node_key === "N6B_PRICING_BOM",
        ).assignee_policy,
        { kind: "user", id: "admin-a" },
      );
      assert.deepEqual(
        next.nodes.find(
          (n: { node_key: string }) => n.node_key === "N8_CEO_APPROVE",
        ).assignee_policy,
        { kind: "user", id: "admin-b" },
      );
      const assignments = resolveAssignment(qc, {}, "admin-a", null);
      assert.deepEqual(assignments, [["admin-a", null]]);
      const [[assignee, role]] = assignments;
      await pool.query(`INSERT INTO senche.biz_sample(id,code,name,status,owner_id,extra_data)
        VALUES('review','REV1','Review sample','pending','admin-a','{"submitterId":"admin-a"}'),
              ('ordinary','ORD1','Ordinary sample','stored','admin-b','{"submitterId":"admin-b"}');
        INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow)
        VALUES('review-wf','review','standard-sample-v1/four-roles','active','{}',true);`);
      await pool.query(
        `INSERT INTO senche.wf_task(id,instance_id,node_id,assignee_user_id,assignee_role_id,status)
        VALUES('review-task','review-wf','N6C_QC_AUDIT',$1,$2,'active')`,
        [assignee, role],
      );
      const masked = (
        await pool.query(
          `SELECT senche.stage_sample_projection(s,'admin-a') AS p FROM senche.biz_sample s WHERE id='review'`,
        )
      ).rows[0].p;
      assert(!("submitterId" in masked));
      await assert.rejects(
        pool.query(
          `SELECT senche.stage_sample_list_v1('admin-a','samples.list','{"submitterId":"admin-b"}')`,
        ),
        /FORBIDDEN/,
      );
      const other = (
        await pool.query(
          `SELECT senche.stage_sample_list_v1('admin-b','samples.list','{"submitterId":"admin-b"}') AS p`,
        )
      ).rows[0].p;
      assert.equal(other.blind, false);
      assert.deepEqual(
        other.rows.map((s: { submitterId: string; id: string }) => [
          s.id,
          s.submitterId,
        ]),
        [["ordinary", "admin-b"]],
      );
      assert.equal(
        next.nodes.find((n: { node_key: string }) => n.node_key === "N1_SUBMIT")
          .assignee_policy.kind,
        "owner",
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM senche.biz_excel_template WHERE deleted_at IS NULL AND workflow_version_id=$1",
            [oldVersion],
          )
        ).rows[0].n,
        0,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM senche.biz_excel_template WHERE deleted_at IS NULL AND workflow_version_id=$1",
            [nextVersion],
          )
        ).rows[0].n,
        check.repinTemplates,
      );
      await assert.rejects(
        pool.query(
          "INSERT INTO senche.sys_role(id,name,data_scope) VALUES('fifth','Fifth','SELF')",
        ),
        /sys_role_four_active_roles/,
      );
      await assert.rejects(
        pool.query(
          "UPDATE senche.sys_role SET deleted_at=now() WHERE id='internal_buyer'",
        ),
        /sys_role_four_active_roles/,
      );
      assert.equal(
        (await consolidateRoles(pool, { workspace, apply: true })).outcome,
        "already_applied",
      );
    }),
);

test(
  "Four roles: blocks unclassified accounts and active samples; preserves identity, grants and history after confirmed assignment",
  { skip },
  () =>
    withIsolatedPg(async (pool) => {
      await migrate(pool);
      await pool.query(
        "INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)",
        [workspace],
      );
      await pool.query(`
      INSERT INTO senche.sys_user(id,name,status) VALUES('buyer-1','测试买手','active');
      INSERT INTO senche.sys_user_identity(id,user_id,provider,openid) VALUES('wx-1','buyer-1','wechat_openid_sha256',repeat('a',64));
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES('buyer-old','buyer-1','labor_buyer');
      INSERT INTO senche.sys_user_access_token(id,user_id,token_digest,expires_at,client_scope)
        VALUES('old-token','buyer-1',repeat('b',64),now()+interval '15 minutes','web');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id) VALUES('sample-1','SP-1','测试样品','draft','buyer-1');
      INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow)
        VALUES('run-1','sample-1','standard-sample-v1/1','active','{}',true);
    `);
      await reviewers(pool);
      const blocked = await consolidateRoles(pool, {
        workspace,
        assignees,
        apply: true,
      });
      assert.equal(blocked.outcome, "blocked");
      assert.equal(blocked.blockers.accountsWithoutCanonicalRole, 1);
      assert.equal(blocked.blockers.inFlightWorkflowsWithLegacyRole, 1);
      assert.equal(
        (
          await pool.query(
            "SELECT deleted_at FROM senche.sys_user_role WHERE id='buyer-old'",
          )
        ).rows[0].deleted_at,
        null,
      );
      await pool.query(`
      INSERT INTO senche.sys_user_role(id,user_id,role_id,inbound_confirm) VALUES('buyer-current','buyer-1','internal_buyer',true);
      UPDATE senche.wf_instance SET status='completed' WHERE id='run-1';
    `);
      const applied = await consolidateRoles(pool, {
        workspace,
        assignees,
        apply: true,
      });
      assert.equal(
        applied.outcome,
        "applied",
        JSON.stringify(applied.blockers),
      );
      assert.equal(applied.retiringMemberships, 1);
      const result = (
        await pool.query(`SELECT u.id,u.token_version,ur.role_id,ur.inbound_confirm,i.openid
      FROM senche.sys_user u JOIN senche.sys_user_role ur ON ur.user_id=u.id AND ur.deleted_at IS NULL
      JOIN senche.sys_user_identity i ON i.user_id=u.id WHERE u.id='buyer-1'`)
      ).rows;
      assert.deepEqual(result, [
        {
          id: "buyer-1",
          role_id: "internal_buyer",
          inbound_confirm: true,
          token_version: 2,
          openid: "a".repeat(64),
        },
      ]);
      const grants = (
        await pool.query(
          `SELECT role_id,data_scope FROM senche.stage_sample_grants('buyer-1','inbound:confirm')`,
        )
      ).rows;
      assert.deepEqual(grants, [
        { role_id: "internal_buyer", data_scope: "SELF" },
      ]);
      assert.equal(
        (
          await pool.query(
            `SELECT * FROM senche.stage_sample_grants('buyer-1','workflow:node:approve')`,
          )
        ).rowCount,
        0,
      );

      assert(
        (
          await pool.query(
            "SELECT revoked_at FROM senche.sys_user_access_token WHERE id='old-token'",
          )
        ).rows[0].revoked_at,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT definition_version_id FROM senche.wf_instance WHERE id='run-1'",
          )
        ).rows[0].definition_version_id,
        oldVersion,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT owner_id FROM senche.biz_sample WHERE id='sample-1'",
          )
        ).rows[0].owner_id,
        "buyer-1",
      );
    }),
);
