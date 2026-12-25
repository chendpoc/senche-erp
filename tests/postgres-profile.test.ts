import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { withIsolatedPg } from "./helpers/postgres.ts";
import { migrate } from "../packages/database/src/migrate.ts";
import { testWorkspaceId } from "../scripts/fixtures/workspace.ts";

const token = () => randomBytes(32).toString("hex");

test("personal profile onboarding, validation and invitation member projection", { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (pool) => {
    await migrate(pool);
    const access = token();
    await pool.query("INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)", [testWorkspaceId]);
    await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
    await pool.query(
      `INSERT INTO senche.sys_user_access_token(id,user_id,client_scope,token_digest,expires_at)
       VALUES('admin','system-bootstrap','web',$1,now()+interval '10 minutes')`,
      [access],
    );
    const digest = token();
    const invite = (
      await pool.query("SELECT public.senche_member_admin_v1($1,$2,'create',$3) AS data", [
        testWorkspaceId,
        access,
        { digest, roles: ["external_buyer"], maxUses: 1, minutes: 10, remark: "验收邀请" },
      ])
    ).rows[0].data;
    const identity = token();
    const appid = "wx1234567890123456";
    const joined = (
      await pool.query("SELECT public.senche_member_join_v1($1,$2) AS data", [
        testWorkspaceId,
        { client: "miniprogram", digest, identity, appid, source: identity },
      ])
    ).rows[0].data;
    const userId = joined.user.id;
    const profile = async (operation: string, input: object) =>
      (
        await pool.query("SELECT public.senche_profile_v1($1,$2,$3,$4,$5) AS data", [
          testWorkspaceId,
          appid,
          identity,
          operation,
          input,
        ])
      ).rows[0].data;
    const initial = await profile("profile.get", {});
    assert.equal(initial.complete, false);
    await assert.rejects(profile("profile.update", { name: "", phone: "123" }), /INVALID_ARGUMENT/);
    await assert.rejects(profile("profile.update", { name: "林悦", phone: "13800138000", extra: "x" }), /INVALID_ARGUMENT/);
    const saved = await profile("profile.update", {
      name: "林悦",
      phone: "13800138000",
      department: "家居生活组",
      position: "外部买手",
    });
    assert.equal(saved.complete, true);
    assert.equal(saved.phone, "13800138000");
    const account = (await pool.query("SELECT name, service_fields->'profile' AS profile FROM senche.sys_user WHERE id=$1", [userId])).rows[0];
    assert.equal(account.name, "林悦");
    assert.equal(account.profile.department, "家居生活组");
    const reread = await profile("profile.get", {});
    assert.equal(reread.complete, true);
    assert.equal(reread.position, "外部买手");
    const listed = (
      await pool.query("SELECT public.senche_member_admin_v1($1,$2,'list',$3) AS data", [
        testWorkspaceId,
        access,
        {},
      ])
    ).rows[0].data;
    const record = listed.rows.find((row: { id: string }) => row.id === invite.id);
    assert.equal(record.users.length, 1);
    assert.equal(record.users[0].id, userId);
    assert.equal(record.users[0].profile.phone, "13800138000");
    assert.equal(record.users[0].profile.department, "家居生活组");
    const audit = await pool.query("SELECT action FROM senche.sys_audit_log WHERE actor_id=$1 AND action='profile.update'", [userId]);
    assert.equal(audit.rowCount, 1);
  });
});
