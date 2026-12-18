const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("../apps/miniprogram/services/warehouse-api.js");
let component;
global.Component = (options) => {
  component = options;
};
require("../apps/miniprogram/components/node-form/index.ts");
delete global.Component;

async function setup(t, view, preview) {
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
    if (action === "workflow.previewFields" && preview) return preview(input);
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

test("shared logistics previews required fields and drops hidden branch changes", async (t) => {
  const mode = {
    field_key: "picked_fulfilment", type: "select", affectsFields: true, permission: "editable",
    validation: { options: ["direct", "destination"] },
  };
  const view = { nodeKey: "N6E_LOGISTICS", shared: true, fields: [mode] };
  const { form, calls } = await setup(t, view, ({payload}) => ({
    fields: [mode, { field_key: payload.picked_fulfilment + "_address", permission: "editable", type: "short_text", required: true }],
  }));
  const change = (index, value) => form.change({ currentTarget: { dataset: { index } }, detail: { value } });
  form.openPicker({currentTarget:{dataset:{index:0}}});
  change(0, ["direct"]);
  assert.equal(form.data.pickerField, null);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(form.data.fields[1].field_key, "direct_address");
  change(1, "工厂");
  change(0, ["destination"]);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(form.data.fields[1].field_key, "destination_address");
  change(1, "目的仓");
  await form.submit();
  assert.deepEqual(calls[0].payload, { picked_fulfilment: "destination", destination_address: "目的仓" });
});

test("shared bound form uploads material, keeps its revision and reads submission history", async t => {
  const { form, calls } = await setup(t, {
    shared: true, nodeKey: "next",
    boundForms: [{
      nodeKey: "start", taskId: "task-1", formVersionId: "proof", formRevision: 3,
      title: "凭证单", required: true, allowedActions: ["submit"],
      fields: [{ field_key: "proof", label: "凭证", type: "file", permission: "editable" }],
      history: [{ revision: 3, actorName: "经办人", values: { proof: "cloud://s/old.doc" } }],
    }],
  });
  assert.equal(form.data.forms[0].statusLabel, "已提交");
  Object.assign(form.data, { nodeKey: "start", formVersionId: "proof", taskId: "task-1" });
  await form.load();
  assert.equal(form.data.actionLabel, "提交修改");
  assert.equal(form.data.history[0].actor, "经办人");
  assert.equal(form.data.history[0].values[0].value, "已上传");
  form.triggerEvent = () => {};
  api.draftOwner.mock.mockImplementation(() => "owner");
  t.mock.method(api, "callAction", async (action, args) => {
    assert.equal(action, "uploads.download");
    assert.deepEqual(args, [{ object_key: "cloud://s/old.doc" }]);
    return { url: "https://signed.example/report", mime: "application/msword", object_key: "cloud://s/old.doc" };
  });
  let type;
  global.wx.downloadFile = ({ success }) => success({ statusCode: 200, tempFilePath: "temp" });
  global.wx.openDocument = ({ fileType, success }) => { type = fileType; success(); };
  await form.openFile({ currentTarget: { dataset: { file: form.data.history[0].values[0].files[0] } } });
  assert.equal(type, "doc");
  global.wx.chooseMessageFile = ({ success }) => success({ tempFiles: [{ name: "报价.docx", path: "local" }] });
  t.mock.method(api, "uploadFlowFile", async (file, sampleId) => "cloud://" + sampleId + "/" + file.name);
  await form.attach({ currentTarget: { dataset: { index: 0 } } });
  await form.submit();
  assert.deepEqual(calls, [{ sampleId: "s", nodeKey: "start", actionType: "submit", formVersionId: "proof",
    taskId: "task-1", formRevision: 3, expectedVersion: 7, payload: { proof: "cloud://s/报价.docx" }, comment: "" }]);
});
