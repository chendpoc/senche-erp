import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { phoneNumberFields } from "../cloudfunctions/sencheWarehouse/postgres/auth.mts";
import {
  exchangeBridgeAssertion,
  signBridgeAssertion,
} from "../cloudfunctions/sencheWarehouse/postgres/bridge.mts";
import { createPool } from "../cloudfunctions/sencheWarehouse/postgres/database.mts";
import { provisionGatewayAdmin } from "../cloudfunctions/sencheWarehouse/postgres/gateway.mts";
import { migrate } from "../cloudfunctions/sencheWarehouse/postgres/migrate.mts";
import { approvedDemoWorkspaceId as workspace } from "../cloudfunctions/sencheWarehouse/postgres/rbac-access.mts";
import { sharedCreate } from "../cloudfunctions/sencheWarehouse/postgres/shared-create.mts";
import { sharedWebAllowlist } from "../cloudfunctions/sencheWarehouse/postgres/shared-web-allowlist.mts";
import { sharedWebSession } from "../cloudfunctions/sencheWarehouse/postgres/shared-web-session.mts";
import { sharedWebSnapshot } from "../cloudfunctions/sencheWarehouse/postgres/shared-web-snapshot.mts";

const { createHandler, APP_ID, WORKSPACE_ID } = createRequire(import.meta.url)(
  "../cloudfunctions/sencheWarehouse/handler.js",
);
const hash = (v: string) => createHash("sha256").update(v).digest("hex");
const rpc = {
  senche_mp_bridge_v1: [
    "workspace",
    "operation",
    "identity_hash",
    "union_hash",
    "phone_hash",
    "masked_phone",
    "access_hash",
    "refresh_hash",
    "jti",
    "issued_at",
    "expires_at",
  ],
  senche_web_session_v1: [
    "workspace",
    "operation",
    "presented_hash",
    "identity_hash",
    "new_access_hash",
    "new_refresh_hash",
  ],
  senche_web_allowlist_v1: ["workspace", "access_hash", "operation", "input"],
  senche_mp_create_v1: [
    "workspace",
    "identity_hash",
    "access_hash",
    "request_id",
    "operation",
    "definition_id",
    "expected",
    "change",
  ],
  senche_web_snapshot_v1: ["workspace", "access_hash"],
} as const;

test(
  "web admission → signed buyer bind → sample creation → web snapshot → immediate token revocation",
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const db = "client_loop_" + randomUUID().replaceAll("-", "");
    const ctl = createPool({ DATABASE_URL: url.href });
    await ctl.query("CREATE DATABASE " + db);
    url.pathname = "/" + db;
    const pool = createPool({ DATABASE_URL: url.href });
    const config = {
      workspace,
      appid: APP_ID,
      apiKey: "fixture-service-key",
      phoneSecret: randomBytes(32).toString("hex"),
      signingKey: randomBytes(32).toString("hex"),
    };
    const request: typeof fetch = async (url, options) => {
      assert.equal(
        new Headers(options?.headers).get("authorization"),
        "Bearer " + config.apiKey,
      );
      const name = String(url).split("/").at(-1) as keyof typeof rpc;
      assert.ok(Object.hasOwn(rpc, name));
      const p = JSON.parse(String(options?.body));
      assert.deepEqual(Object.keys(p).sort(), [...rpc[name]].sort());
      const keys: readonly string[] = rpc[name];
      const connection = await pool.connect();
      try {
        await connection.query("BEGIN");
        await connection.query("SET LOCAL ROLE service_role");
        const args = keys.map((_, i) => "$" + (i + 1)).join(",");
        const result = await connection.query(
          "SELECT public." + name + "(" + args + ") AS result",
          keys.map((k) => p[k]),
        );
        await connection.query("COMMIT");
        return Response.json(result.rows[0].result);
      } catch (err) {
        await connection.query("ROLLBACK");
        const e = err as { code: string; message: string };
        if (e.code !== "P0001") throw err;
        return Response.json(
          { code: e.code, message: e.message },
          { status: 400 },
        );
      } finally {
        connection.release();
      }
    };
    try {
      await migrate(pool);
      for (const role of ["anon", "authenticated", "service_role"])
        if (
          !(await pool.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role]))
            .rowCount
        )
          await pool.query("CREATE ROLE " + role);
      for (const name of [
        "101_mp_auth_rpc",
        "102_mp_warehouse_read",
        "103_web_session",
        "104_web_allowlist",
        "105_mp_create",
        "106_web_snapshot",
        "110_mp_bridge",
      ])
        await pool.query(
          await readFile(
            new URL(
              "../cloudfunctions/sencheWarehouse/postgres/shared-sql/" +
                name +
                ".sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
      const admin = "trusted-cross-client-admin";
      const buyer = "trusted-cross-client-buyer";
      const adminPhone = "13800000001";
      const buyerPhone = "13800000002";
      const { phoneHmac, phoneMasked } = phoneNumberFields(
        adminPhone,
        config.phoneSecret,
      );
      await provisionGatewayAdmin(
        pool,
        { identityDigest: hash(admin), phoneHmac, maskedPhone: phoneMasked },
        workspace,
      );
      const bind = (openid: string, phone: string) =>
        exchangeBridgeAssertion(
          signBridgeAssertion(
            {
              appid: APP_ID,
              openid,
              phone_e164: "+86" + phone,
              operation: "bind",
            },
            config.signingKey,
          ),
          config,
          request,
        );
      const verified = await bind(admin, adminPhone);
      assert.ok(verified.ok, verified.code);
      const webCode = await sharedWebSession(
        "issueWebLogin",
        {
          client: "miniprogram",
          accessToken: verified.data!.access_token,
          openId: admin,
        },
        workspace,
        config.apiKey,
        request,
      );
      assert.ok(webCode.ok, webCode.code);
      const webLogin = await sharedWebSession(
        "webLogin",
        { client: "web", accessToken: webCode.data!.token },
        workspace,
        config.apiKey,
        request,
      );
      assert.ok(webLogin.ok, webLogin.code);
      const web = {
        client: "web" as const,
        accessToken: webLogin.data!.access_token,
        phoneSecret: config.phoneSecret,
      };
      const allowlist = (op: string, input: unknown) =>
        sharedWebAllowlist(
          "allowlist." + op,
          [input],
          web,
          workspace,
          config.apiKey,
          request,
        );
      assert.equal((await bind(buyer, buyerPhone)).code, "ALLOWLIST_NOT_FOUND");
      const added = await allowlist("create", {
        name: "外部买手",
        phone: buyerPhone,
        dept_id: "root",
        preset_role_ids: ["external_buyer"],
      });
      assert.ok(added.ok, added.code);
      const login = await bind(buyer, buyerPhone);
      assert.ok(login.ok, login.code);
      const scope = {
        id: WORKSPACE_ID,
        memberId: login.data!.user.id,
        accountId: hash(buyer),
      };
      const fields = {
        name: "跨端验收杯",
        category: ["家居生活", "杯壶器皿"],
        spec: "350 mL",
        quantity: 2,
        supplier: "厂家",
        carrier: "顺丰速运",
        trackingNo: "MP-WEB-001",
        images: [],
      };
      const handler = createHandler({
        read: assert.fail,
        commit: assert.fail,
        warehousePayloadLimit: Infinity,
        env: { SENCHE_WAREHOUSE_SIGNING_KEY: config.signingKey },
      });
      const save = (requestId: string) => {
        const event = {
          action: "saveSample",
          args: [fields, "", requestId, { intent: "createNew", scope }],
        };
        return sharedCreate(
          event,
          {
            client: "miniprogram",
            openId: buyer,
            accessToken: login.data!.access_token,
          },
          workspace,
          config.apiKey,
          (read, commit) =>
            handler(
              event,
              { APPID: APP_ID, OPENID: buyer, ENV: "fixture" },
              undefined,
              undefined,
              { read, commit },
            ),
          request,
        );
      };
      const requestId = "cross-client-create-001";
      const created = await save(requestId);
      assert.ok(created.ok, created.code);
      const snapshot = await sharedWebSnapshot(
        [],
        web,
        workspace,
        config.apiKey,
        request,
      );
      assert.ok(snapshot.ok, snapshot.code);
      assert.ok(
        snapshot.data.samples.some(
          (s: { id: string; name: string }) =>
            s.id === created.data.id && s.name === fields.name,
        ),
      );
      const current = await allowlist("list", {
        search: buyerPhone,
        page: 1,
        pageSize: 2,
      });
      assert.ok(current.ok, current.code);
      const {
        rows: [entry],
      } = current.data as { rows: { id: string; version: number }[] };
      assert.equal(entry.id, (added.data as { id: string }).id);
      const revoke = await allowlist("revoke", {
        id: entry.id,
        version: entry.version,
      });
      assert.ok(revoke.ok, revoke.code);
      const facts = async () =>
        (
          await pool.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM senche.biz_sample s) samples,
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM senche.wf_instance i) instances,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM senche.wf_task t) tasks,
      (SELECT jsonb_agg(to_jsonb(f) ORDER BY path,entry) FROM senche.gateway_warehouse_fragment f) fragments,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM senche.sys_audit_log l) audit`)
        ).rows[0];
      const before = await facts();
      assert.equal(before.samples.length, 1);
      assert.equal(before.instances.length, 1);
      assert.equal(before.tasks.length, 1);
      for (const id of [requestId, "cross-client-create-002"]) {
        const denied = await save(id);
        assert.equal(denied.status, 401);
        assert.equal(denied.code, "UNAUTHORIZED");
      }
      assert.deepEqual(await facts(), before);
    } finally {
      await pool.end();
      await ctl.query("DROP DATABASE " + db);
      await ctl.end();
    }
  },
);
