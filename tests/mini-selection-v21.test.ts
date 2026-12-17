const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("../apps/miniprogram/services/warehouse-api.js");
let component;
global.Component = (options) => {
  component = options;
};
require("../apps/miniprogram/components/node-form/index.ts");
delete global.Component;

async function setup(t, view) {
  const calls = [];
  global.wx = { showToast() {}, removeStorageSync() {}, navigateBack() {} };
  t.after(() => {
    delete global.wx;
  });
  t.mock.method(api, "draftOwner", () => "");
  t.mock.method(api, "flowRequest", async (action, input) => {
    if (action === "workflow.currentNode")
      return {
        definitionId: "standard-sample-v21",
        expectedVersion: 7,
        instanceId: "instance",
        history: [],
        fields: [],
        allowedActions: ["submit"],
        ...view,
      };
    assert.equal(action, "workflow.executeAction");
    calls.push(input);
  });
  const form = {
    ...component.methods,
    data: { ...component.data, sampleId: "s", editable: true },
    setData(patch) {
      Object.assign(this.data, patch);
    },
  };
  await form.load();
  assert.equal(form.data.error, "");
  return { form, calls };
}

test("skipping discards unsent field changes and requires a reason", async (t) => {
  const { form, calls } = await setup(t, {
    nodeKey: "N6D_DESIGN",
    canSkip: true,
    fields: [
      { field_key: "design_days", permission: "editable", type: "number" },
    ],
  });
  form.changes.design_days = 8;
  form.toggleSkip({ detail: { value: true } });
  await form.submit();
  assert.equal(calls.length, 0);
  form.comment({ detail: { value: "沿用原包装" } });
  await form.submit();
  assert.equal(calls[0].skip, true);
  assert.equal(calls[0].comment, "沿用原包装");
  assert.deepEqual(calls[0].payload, {});
});

test("schedule return targets only the checked specialist", async (t) => {
  const { form, calls } = await setup(t, {
    nodeKey: "N7_EXEC_OFFICE",
    allowedActions: ["reject"],
  });
  form.comment({ detail: { value: "核价错误" } });
  await form.submit();
  assert.equal(calls.length, 0);
  form.target({ detail: { value: ["N6B_PRICING_BOM"] } });
  await form.submit();
  assert.deepEqual(calls[0].returnNodeKeys, ["N6B_PRICING_BOM"]);
  assert.equal(calls[0].expectedVersion, 7);
});

test("declining order requires a reason and transmits an approval decision", async (t) => {
  const { form, calls } = await setup(t, {
    nodeKey: "N8_CEO_APPROVE",
    allowedActions: ["approve"],
    fields: [
      {
        field_key: "order_decision",
        type: "select",
        options: ["order", "decline"],
        permission: "editable",
        value: "decline",
      },
    ],
  });
  assert.equal(form.data.fields[0].display, "不批准");
  await form.submit();
  assert.equal(calls.length, 0);
  form.comment({ detail: { value: "预算不足" } });
  await form.submit();
  assert.deepEqual(calls[0].payload, { order_decision: "decline" });
  assert.equal(calls[0].actionType, "approve");
});
