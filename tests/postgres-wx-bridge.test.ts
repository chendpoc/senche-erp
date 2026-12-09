import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  exchangeBridgeAssertion,
  signBridgeAssertion,
  verifyBridgeAssertion,
} from "../cloudfunctions/sencheWarehouse/postgres/bridge.mts";
import { createPool } from "../cloudfunctions/sencheWarehouse/postgres/database.mts";
import { migrate } from "../cloudfunctions/sencheWarehouse/postgres/migrate.mts";
import { phoneNumberFields } from "../cloudfunctions/sencheWarehouse/postgres/auth.mts";
import { approvedDemoWorkspaceId } from "../cloudfunctions/sencheWarehouse/postgres/rbac-access.mts";

const appid = "wx0000000000000001";
const signingKey = randomBytes(32).toString("hex");
const openid = "trusted-wechat-test-member";
const config = {
  appid,
  signingKey,
  phoneSecret: randomBytes(32).toString("hex"),
  workspace: approvedDemoWorkspaceId,
  apiKey: "fixture",
};
const session = () =>
  signBridgeAssertion({ appid, openid, operation: "session" }, signingKey);

test("WeChat bridge binds issuer, app, purpose and exact 60-second lifetime to each signature", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const proof = session();
  const claim = verifyBridgeAssertion(proof, appid, signingKey);
  assert.equal(claim.exp - claim.iat, 60);
  assert.equal(claim.iss, "wx-cloud-bridge");
  assert.notEqual(
    claim.jti,
    verifyBridgeAssertion(session(), appid, signingKey).jti,
  );
  assert.throws(
    () => signBridgeAssertion({ appid, openid, operation: "bind" }, signingKey),
    /INVALID_INPUT/,
  );
  assert.throws(
    () =>
      signBridgeAssertion(
        { appid, openid, operation: "session", phone_e164: "+8613800001234" },
        signingKey,
      ),
    /INVALID_INPUT/,
  );
  assert.throws(
    () => signBridgeAssertion({ appid, openid, operation: "session" }, "weak"),
    /AUTH_SETUP/,
  );
  const [payload, signature] = proof.split(".");
  const replaced = Buffer.from(
    JSON.stringify({ ...claim, openid: "another-trusted-openid-example" }),
  ).toString("base64url");
  for (const bad of [
    replaced + "." + signature,
    payload + ".",
    proof + ".",
    null,
    { openid },
  ]) {
    const denied = await exchangeBridgeAssertion(bad, config, async () =>
      assert.fail("invalid proof contacted PG"),
    );
    assert.equal(denied.code, "UNAUTHORIZED");
  }
  assert.throws(
    () => verifyBridgeAssertion(proof, "wx0000000000000002", signingKey),
    /UNAUTHORIZED/,
  );
  t.mock.timers.setTime(999_000);
  assert.throws(
    () => verifyBridgeAssertion(proof, appid, signingKey),
    /UNAUTHORIZED/,
  );
  t.mock.timers.setTime(1_059_999);
  assert.equal(verifyBridgeAssertion(proof, appid, signingKey).openid, openid);
  t.mock.timers.setTime(1_060_000);
  assert.throws(
    () => verifyBridgeAssertion(proof, appid, signingKey),
    /UNAUTHORIZED/,
  );
});

test(
  "PG atomically spends WeChat proofs even on rejected admission and concurrent exchanges issue one session",
  {
    skip: !process.env.PG_TEST_URL,
  },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: url.href });
    const db = "bridge_" + randomUUID().replaceAll("-", "");
    await control.query("CREATE DATABASE " + db);
    url.pathname = "/" + db;
    const pool = createPool({ DATABASE_URL: url.href });
    const phone = "13800001234";
    const request: typeof fetch = async (url, options) => {
      assert.ok(String(url).endsWith("/rpc/senche_mp_bridge_v1"));
      const raw = String(options?.body);
      assert.ok(!raw.includes(openid) && !raw.includes(phone));
      const p = JSON.parse(raw);
      try {
        const result = await pool.query(
          "SELECT public.senche_mp_bridge_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS data",
          [
            p.workspace,
            p.operation,
            p.identity_hash,
            p.union_hash,
            p.phone_hash,
            p.masked_phone,
            p.access_hash,
            p.refresh_hash,
            p.jti,
            p.issued_at,
            p.expires_at,
          ],
        );
        return Response.json(result.rows[0].data);
      } catch (err) {
        const e = err as { code: string; message: string };
        return Response.json(
          { code: e.code, message: e.message },
          { status: 400 },
        );
      }
    };
    const redeem = (proof: string) =>
      exchangeBridgeAssertion(proof, config, request);
    try {
      await migrate(pool);
      for (const role of ["anon", "authenticated", "service_role"])
        if (
          !(await pool.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role]))
            .rowCount
        )
          await pool.query("CREATE ROLE " + role);
      for (const file of ["101_mp_auth_rpc.sql", "110_mp_bridge.sql"])
        await pool.query(
          await readFile(
            new URL(
              "../cloudfunctions/sencheWarehouse/postgres/shared-sql/" + file,
              import.meta.url,
            ),
            "utf8",
          ),
        );
      await pool.query(
        "INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)",
        [config.workspace],
      );
      await assert.rejects(
        pool.query(
          `SELECT public.senche_mp_bridge_v1($1,'session',repeat('a',64),NULL,NULL,NULL,
      repeat('b',64),repeat('c',64),gen_random_uuid(),floor(extract(epoch FROM now()))::bigint-60,
      floor(extract(epoch FROM now()))::bigint)`,
          [config.workspace],
        ),
        /UNAUTHORIZED/,
      );
      const expired = randomUUID();
      await pool.query(
        "INSERT INTO senche.wx_bridge_receipt VALUES ($1,now()-interval '1 second')",
        [expired],
      );
      const proof = session();
      assert.equal((await redeem(proof)).code, "PHONE_REQUIRED");
      assert.equal((await redeem(proof)).code, "UNAUTHORIZED");
      assert.equal(
        (
          await pool.query(
            "SELECT 1 FROM senche.wx_bridge_receipt WHERE jti=$1",
            [expired],
          )
        ).rowCount,
        0,
      );
      const bind = () =>
        signBridgeAssertion(
          { appid, openid, operation: "bind", phone_e164: "+86" + phone },
          signingKey,
        );
      assert.equal((await redeem(bind())).code, "ALLOWLIST_NOT_FOUND");
      const fields = phoneNumberFields(phone, config.phoneSecret);
      await pool.query(
        "INSERT INTO senche.sys_mp_allowlist(id,phone_hmac,phone_masked) VALUES($1,$2,$3)",
        ["allow", fields.phoneHmac, fields.phoneMasked],
      );
      await pool.query(
        "INSERT INTO senche.sys_mp_allowlist_role(id,allowlist_id,role_id) VALUES('role','allow','internal_buyer')",
      );
      const same = bind();
      const results = await Promise.all([
        redeem(same),
        redeem(same),
        redeem(same),
      ]);
      assert.equal(
        results.filter((r) => r.ok).length,
        1,
        JSON.stringify(results.map((r) => r.code)),
      );
      assert.equal(results.filter((r) => r.code === "UNAUTHORIZED").length, 2);
      assert.equal(
        (await pool.query("SELECT id FROM senche.sys_user_access_token"))
          .rowCount,
        1,
      );
      const login = await redeem(session());
      assert.equal(login.ok, true, login.code);
      assert.ok(login.data?.permissions.length);
      const acl =
        await pool.query(`SELECT has_function_privilege('anon',p.oid,'EXECUTE') AS anon,
      has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated,
      has_function_privilege('service_role',p.oid,'EXECUTE') AS service
      FROM pg_proc p WHERE proname='senche_mp_bridge_v1'`);
      assert.deepEqual(acl.rows, [
        { anon: false, authenticated: false, service: true },
      ]);
    } finally {
      await pool.end();
      await control.query("DROP DATABASE " + db);
      await control.end();
    }
  },
);
