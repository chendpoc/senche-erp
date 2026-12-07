const { test } = require("node:test");
const assert = require("node:assert/strict");

test("mini launch waits for admission, attaches the issued token and redirects when a session is revoked", async (t) => {
  const file = require.resolve("../apps/miniprogram/services/warehouse-api");
  delete require.cache[file];
  const { initialize } = require("../apps/miniprogram/services/cloudbase");
  assert.equal(typeof initialize, "function");
  t.mock.method(
    require("../apps/miniprogram/services/cloudbase"),
    "initialize",
    () => ({ state: "initialized" }),
  );
  const config = require("../apps/miniprogram/config/cloudbase");
  const page = { route: "pages/samples/index" };
  const calls = [];
  const routes = [];
  let revoked = false;
  Object.assign(globalThis, {
    getCurrentPages: () => [page],
    wx: {
      reLaunch: ({ url }) => routes.push(url),
      cloud: {
        callFunction: async ({ data }) => {
          calls.push(data);
          if (data.action === "checkRelease")
            return { result: { ok: true, data: config } };
          if (data.action === "auth.mpSession")
            return {
              result: {
                ok: true,
                data: {
                  user: { id: "u" },
                  permissions: ["sample:list:view"],
                  expires_in: 900,
                  access_token: "proof",
                  refresh_token: "refresh",
                },
              },
            };
          return {
            result: revoked
              ? { ok: false, status: 401, code: "ACCOUNT_DISABLED" }
              : { ok: true, data: { user: { id: "u" } } },
          };
        },
      },
    },
  });
  t.after(() => {
    delete globalThis.wx;
    delete globalThis.getCurrentPages;
    delete require.cache[file];
  });
  const api = require(file);
  await Promise.all([api.startSession(), api.getSnapshot()]);
  assert.equal(calls.filter((v) => v.action === "auth.mpSession").length, 1);
  assert.equal(
    calls.find((v) => v.action === "getSnapshot").access_token,
    "proof",
  );
  assert.equal(api.hasPerm("sample:list:view"), true);
  revoked = true;
  await assert.rejects(api.getSnapshot(), { code: "ACCOUNT_DISABLED" });
  assert.equal(api.hasPerm("sample:list:view"), false);
  assert.equal(api.authReason(), "ACCOUNT_DISABLED");
  assert.deepEqual(routes, ["/pages/auth-gate/index"]);
});
