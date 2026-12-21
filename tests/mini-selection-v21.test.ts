const test = require("node:test");
const assert = require("node:assert/strict");
const api = require("../apps/miniprogram/services/warehouse-api.js");
let component;
global.Component = (options) => {
  component = options;
};
require("../apps/miniprogram/components/node-form/index.ts");
delete global.Component;

async function setup(t, view, preview, savedDraft) {
  const calls = [];
  global.wx = { showToast() {}, removeStorageSync() {}, navigateBack() {},
    getStorageSync: key => savedDraft?.[key],
  };
  t.after(() => {
    delete global.wx;
  });
  t.mock.method(api, "draftOwner", () => savedDraft ? "me" : "");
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

test("shared schedule restores only this instance version and refreshes calculated dates before submission", async t => {
  const day = { field_key:"transport_days", type:"number", label:"运输天数", affectsFields:true, permission:"editable",value:1 };
  const delivery = { field_key:"estimated_delivery_date", type:"date", label:"预计交期", permission:"readonly",value:"2026-12-31" };
  const done = Promise.withResolvers();
  const previewed=[];
  const {form,calls}=await setup(t,{
    nodeKey:"N7_EXEC_OFFICE",shared:true,fields:[day,delivery],
  }, ({payload})=>{
    previewed.push(payload);
    done.resolve();
    return {fields:[day,{...delivery,value:"2027-01-04"}]};
  },{
    'senche.node-form.v1/["me","s","instance","N7_EXEC_OFFICE",6]':{transport_days:10},
    'senche.node-form.v1/["me","s","instance","N7_EXEC_OFFICE",7]':{transport_days:"5"},
  });
  assert.equal(form.data.projecting,true);
  await form.submit();
  assert.equal(calls.length,0);
  await done.promise;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(form.data.fields.find(f=>f.field_key==="estimated_delivery_date").value,"2027-01-04");
  assert.deepEqual(previewed,[{transport_days:5}]);
  await form.submit();
  assert.deepEqual(calls[0].payload,{transport_days:5});
});

test("buyer BOM dependency blocks only final submission and retains draft input", async t=>{
  const {form,calls}=await setup(t,{
    nodeKey:"N6B_PRICING_BOM",shared:true,submitBlocked:"请先完成买手 BOM 报价",allowedActions:["submit","update"],
  });
  assert.ok(form.data.blocked);
  await form.submit();
  assert.equal(calls.length,0);
  form.choose({detail:{value:"update"}});
  assert.equal(form.data.blocked,"");
});

test("完成表单后返回档案，即使服务端投影没有流程定义标识", async t=>{
  const {form,calls}=await setup(t,{
    nodeKey:"N6B_PRICING_BOM",definitionId:undefined,shared:true,
  });
  let returns=0;
  wx.navigateBack=()=>{returns++;};
  await form.submit();
  assert.equal(calls.length,1);
  assert.equal(returns,1);
});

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
    history: [
      {nodeKey:"N8_CEO_APPROVE",actionType:"approve",field_diffs:[{field_key:"order_decision",new_value:"decline"}]},
      {nodeKey:"N8_CEO_APPROVE",actionType:"approve",field_diffs:[]},
      {nodeKey:"N8_CEO_APPROVE",actionType:"reject",field_diffs:[]},
    ],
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
  assert.equal(form.data.actionLabel, "确认不批准");
  assert.deepEqual(form.data.history.map(row=>row.actionLabel), ["不批准下单","已审批","退回"]);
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

const inputEvent = (index, value) => ({ currentTarget: { dataset: { index } }, detail: { value } });

test("risk preview blocks stale submission, keeps the latest answer and locates the dependent required field", async t => {
  const question = {
    field_key: "supplier_risk_free",
    type: "select",
    label: "供应商是否无风险",
    affectsFields: true,
    permission: "editable",
    validation: { options: ["yes", "no"] },
    required: true,
  };
  const detail = {
    field_key: "risk",
    label: "是：哪里有风险？",
    type: "short_text",
    permission: "editable",
    required: true,
  };
  const credentials = { field_key: "credentials_complete", label: "资质齐全", type: "select", permission: "editable", value: "yes" };
  const old = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { form, calls } = await setup(
    t,
    {
      nodeKey: "N3_SAMPLE_AUDIT",
      shared: true,
      allowedActions: ["approve", "reject"],
      fields: [question, credentials],
    },
    ({ payload }) => {
      if (payload.supplier_risk_free === "no") {
        started.resolve();
        return old.promise;
      }
      return { fields: [question, detail, credentials] };
    },
  );
  assert.equal(form.data.fields[0].inlineChoice, true);
  form.change(inputEvent(0, "no"));
  await started.promise;
  form.change(inputEvent(0, "yes"));
  await form.submit();
  assert.equal(calls.length, 0);
  assert.equal(form.data.projecting, true);
  await new Promise(resolve => setTimeout(resolve, 300));
  old.resolve({ fields: [question, credentials] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(form.data.fields[0].display, "是");
  assert.equal(form.data.fields[1].field_key, "risk");
  await form.submit();
  assert.equal(form.data.invalidKey, "field-risk");
  assert.equal(calls.length, 0);
  form.change(inputEvent(1, "包装易损"));
  await form.submit();
  assert.deepEqual(calls[0].payload, { supplier_risk_free: "yes", risk: "包装易损" });
});

test("projection failure can retry with unsent inputs and rejection bypasses required fields", async t => {
  const field = {
    field_key: "source",
    label: "来源",
    permission: "editable",
    type: "select",
    affectsFields: true,
    validation: { options: ["yes", "no"] },
  };
  let retry = false;
  const { form, calls } = await setup(
    t,
    {
      nodeKey: "N5_PRODUCT_MEETING",
      shared: true,
      allowedActions: ["submit", "reject"],
      fields: [field],
    },
    ({ payload }) => {
      if (!retry) throw new Error("请重试");
      assert.deepEqual(payload, { source: "yes" });
      return {
        fields: [field, { field_key: "detail", type: "short_text", required: true, permission: "editable" }],
      };
    },
  );
  form.change(inputEvent(0, "yes"));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(form.data.projectionError, "请重试");
  await form.submit();
  assert.equal(calls.length, 0);
  retry = true;
  form.scheduleProjection();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(form.data.projectionError, "");
  assert.equal(form.data.missingCount, 1);
  form.choose({ detail: { value: "reject" } });
  assert.equal(form.data.actionLabel, "打回重新上会");
  await form.submit();
  assert.equal(form.data.invalidKey, "reason");
  form.comment({ detail: { value: "重新审核" } });
  await form.submit();
  assert.deepEqual(calls[0].payload, {});
  assert.equal(calls[0].actionType, "reject");
});

test("schedule groups preserve field identity and decimal text, and open on a missing item", async t => {
  const { form, calls } = await setup(t, {
    nodeKey: "N6E_LOGISTICS",
    shared: true,
    allowedActions: ["submit", "update"],
    fields: [
      { field_key: "design_days", label: "出图天数", type: "number", permission: "editable", required: true },
      { field_key: "weight", label: "产品重量", type: "decimal", permission: "editable", required: true },
      { field_key: "schedule_start_date", label: "排期起算日", type: "date", permission: "editable" },
      { field_key: "locked", label: "只读", type: "short_text", permission: "readonly", required: true },
      { field_key: "private", label: "不可查看", type: "short_text", permission: "hidden" },
    ],
  });
  assert.equal(form.data.referenceCount, 1);
  assert.equal(form.data.scheduleCount, 2);
  assert.equal(form.data.scheduleMissing, 1);
  assert.equal(form.data.showSchedule, false);
  assert.equal(form.data.fields[0].field_key, "weight");
  form.change(inputEvent(0, "0."));
  assert.equal(form.data.fields[0].display, "0.");
  form.change(inputEvent(0, "0.25"));
  await form.submit();
  assert.equal(form.data.showSchedule, true);
  assert.equal(form.data.invalidKey, "field-design_days");
  const days = form.data.fields.findIndex(f => f.field_key === "design_days");
  form.change(inputEvent(days, "0"));
  form.toggleSchedule();
  assert.equal(form.data.missingCount, 0);
  await form.submit();
  assert.deepEqual(calls[0].payload, { weight: 0.25, design_days: 0 });
});

test("incomplete updates can be stored and node drafts cannot be written across owners", async t => {
  const view = {
    nodeKey: "N7_EXEC_OFFICE",
    shared: true,
    allowedActions: ["submit", "update"],
    fields: [
      { field_key: "quantity", label: "订单量", type: "number", permission: "editable", required: true },
      { field_key: "notes", label: "意见", type: "short_text", permission: "editable" },
    ],
  };
  const { form, calls } = await setup(t, view);
  const data = new Map();
  global.wx.setStorageSync = (slot, changes) => data.set(slot, structuredClone(changes));
  global.wx.getStorageSync = slot => data.get(slot);
  api.draftOwner.mock.mockImplementation(() => "workspace/buyer");
  await form.load();
  form.change(inputEvent(1, "已确认"));
  form.saveDraft();
  const slot = form.slot;
  assert.deepEqual(data.get(slot), { notes: "已确认" });
  api.draftOwner.mock.mockImplementation(() => "workspace/other");
  form.change(inputEvent(1, "不应保存"));
  form.saveDraft();
  await form.submit();
  assert.equal(calls.length, 0);
  assert.match(form.data.error, /账号已变更/);
  assert.equal(data.get(slot).notes, "已确认");
  await form.load();
  assert.notEqual(form.slot, slot);
  assert.equal(form.data.fields[1].display, "");
  api.draftOwner.mock.mockImplementation(() => "workspace/buyer");
  await form.load();
  assert.equal(form.data.fields[1].display, "已确认");
  form.choose({ detail: { value: "update" } });
  await form.submit();
  assert.equal(calls[0].actionType, "update");
  assert.deepEqual(calls[0].payload, { notes: "已确认" });
});

test("the five specialist forms and executive office group only their writable schedule fields", async t => {
  const fields = [
    {
      field_key: "sample_days",
      label: "打样天数",
      permission: "editable",
      type: "number",
      required: true,
      value: 0,
    },
    { field_key: "production_days", label: "大货时间", permission: "readonly", type: "number" },
    { field_key: "schedule_start_date", label: "起算日", permission: "editable", type: "date" },
    { field_key: "conclusion", label: "本次结论", permission: "editable", type: "short_text" },
  ];
  const view = { nodeKey: "N6A_BUYER_DETAIL", fields, shared: true };
  const { form } = await setup(t, view);
  for (const nodeKey of [
    "N6A_BUYER_DETAIL",
    "N6B_PRICING_BOM",
    "N6C_QC_AUDIT",
    "N6D_DESIGN",
    "N6E_LOGISTICS",
    "N7_EXEC_OFFICE",
  ]) {
    view.nodeKey = nodeKey;
    await form.load();
    assert.equal(form.data.scheduleCount, 2);
    assert.equal(form.data.scheduleMissing, 0);
    assert.equal(form.data.fields.filter(f => f.writable)[0].field_key, "conclusion");
    assert.equal(form.data.referenceCount, 1);
  }
  view.nodeKey = "N5_PRODUCT_MEETING";
  await form.load();
  assert.equal(form.data.scheduleCount, 0);
});

test("conflict reload keeps only the same task's local edits and requires a decision for changed fields", async t => {
  const initial = {
    sampleId: "s", instanceId: "instance", expectedVersion: 7, shared: true, definitionId: "standard-sample-v21",
    activeTaskId: "round-1", nodeKey: "N6B_PRICING_BOM", history: [],
    allowedActions: ["submit", "update"],
    fields: [
      { field_key: "price", label: "指导价", type: "decimal", permission: "editable", value: null },
      { field_key: "design_days", label: "设计天数", type: "number", permission: "editable", value: 3 },
      { field_key: "reference", label: "参考", type: "short_text", permission: "editable", value: "initial" },
    ],
  };
  const {form} = await setup(t, initial, undefined, {});
  const fresh = structuredClone(initial);
  const writes = [];
  api.flowRequest.mock.mockImplementation(async (action, input) => {
    if (action === "workflow.currentNode") return structuredClone(fresh);
    assert.equal(action, "workflow.executeAction");
    writes.push(input);
    if (writes.length === 1) throw Object.assign(new Error("流程已更新"), {code:"CONFLICT_VERSION_MISMATCH"});
  });
  form.choose({detail:{value:"update"}});
  form.change(inputEvent(0,"11.45"));
  const indexOf = key => form.data.fields.findIndex(field => field.field_key === key);
  form.change(inputEvent(indexOf("design_days"),"7"));
  form.change(inputEvent(indexOf("reference"),"private"));
  fresh.expectedVersion = 8;
  fresh.fields[1].value = 5;
  fresh.fields.pop();
  await form.submit();
  assert.equal(writes.length, 1);
  assert.equal(form.data.action,"update");
  assert.equal(form.data.runtime.expectedVersion,8);
  assert.equal(form.changes.price,"11.45");
  assert.ok(!Object.hasOwn(form.changes,"reference"));
  assert.deepEqual(form.data.conflicts,[{key:"design_days",label:"设计天数",mine:"7",latest:"5"}]);
  await form.submit();
  assert.equal(writes.length,1);
  form.resolveConflict({currentTarget:{dataset:{key:"design_days",latest:true}}});
  assert.equal(form.data.fields[1].value,5);
  await form.submit();
  assert.equal(writes.length,2);
  assert.equal(writes[1].actionType,"update");
  assert.equal(writes[1].expectedVersion,8);
  assert.deepEqual(writes[1].payload,{price:11.45});
  form.change(inputEvent(0,"99"));
  fresh.activeTaskId="round-2";
  await form.load(true);
  assert.deepEqual(form.changes,{});
  assert.equal(form.data.action,"submit");
  assert.equal(form.data.fields[0].value,null);
});

test("a second specialist can update independently and the stale task never resubmits on its own", async t => {
  const view = {
    sampleId:"s", instanceId:"instance", expectedVersion:7, activeTaskId:"active", shared:true,
    nodeKey:"N6B_PRICING_BOM", history:[], allowedActions:["submit","update"],
    fields:[{field_key:"price", label:"指导价",type:"decimal",permission:"editable",value:null}],
  };
  const {form} = await setup(t,view,undefined,{});
  form.choose({detail:{value:"update"}});
  form.change(inputEvent(0,"11.45"));
  let writes=0;
  api.flowRequest.mock.mockImplementation(async (action) => {
    if (action === "workflow.currentNode") return {...view,expectedVersion:8};
    writes++;
    throw Object.assign(new Error("已更新"),{code:"VERSION_CONFLICT"});
  });
  await form.submit();
  assert.equal(writes,1);
  assert.equal(form.data.runtime.expectedVersion,8);
  assert.equal(form.data.fields[0].value,"11.45");
  assert.equal(form.data.action,"update");
  assert.equal(form.data.conflicts.length,0);
  assert.match(form.data.notice,/核对/);
  api.draftOwner.mock.mockImplementation(()=>"another");
  await form.load(true);
  assert.deepEqual(form.changes,{});
  assert.equal(form.data.fields[0].value,null);
});

test("consecutive schedule conflicts reload current versions, but automatic retry is bounded", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const field = {field_key:"transport_days",label:"运输天数",type:"number",affectsFields:true,permission:"editable",value:1};
  const view = {sampleId:"s",instanceId:"i",activeTaskId:"task",nodeKey:"N6B_PRICING_BOM",history:[],
    allowedActions:["submit","update"],expectedVersion:7,shared:true,fields:[field]};
  const {form} = await setup(t,view,undefined,{});
  const step = async () => {
    t.mock.timers.tick(260);
    await new Promise(resolve=>setImmediate(resolve));
  };
  let version=8;
  const attempts=[];
  api.flowRequest.mock.mockImplementation(async (action,input)=>{
    if (action==="workflow.currentNode") return {...view,expectedVersion:version};
    assert.equal(action,"workflow.previewFields");
    attempts.push(input.expectedVersion);
    if (version!==input.expectedVersion) throw Object.assign(new Error("stale"),{code:"VERSION_CONFLICT"});
    return {fields:[{...field,value:input.payload.transport_days}]};
  });
  form.change(inputEvent(0,"4"));
  await step();
  await step();
  assert.deepEqual(attempts,[7,8]);
  version=9;
  form.change(inputEvent(0,"5"));
  await step();
  await step();
  assert.deepEqual(attempts,[7,8,8,9]);
  assert.equal(form.data.fields[0].value,"5");
  version=10;
  form.change(inputEvent(0,"6"));
  await step();
  version=11;
  await step();
  await step();
  assert.deepEqual(attempts,[7,8,8,9,9,10]);
  assert.match(form.data.projectionError,/核对/);
  await form.retryProjection();
  await step();
  assert.equal(attempts.at(-1),11);
  assert.equal(form.data.projectionError,"");
  assert.equal(form.data.fields[0].value,"6");
});

test("a failed conflict reread can retry offline drafts but cannot retain content on revocation", async t => {
  const view = {
    sampleId:"s", instanceId:"i", activeTaskId:"t", expectedVersion:7, shared:true,
    nodeKey:"N6B_PRICING_BOM", history:[], allowedActions:["submit","update"],
    fields:[{field_key:"price", label:"指导价",type:"decimal",permission:"editable",value:null}],
  };
  const {form} = await setup(t,view,undefined,{});
  form.choose({detail:{value:"update"}});
  form.change(inputEvent(0,"11.45"));
  let reads=0, writes=0;
  api.flowRequest.mock.mockImplementation(async action=>{
    if(action==="workflow.executeAction"){
      writes++;
      throw Object.assign(new Error("已更新"),{code:"CONFLICT_VERSION_MISMATCH"});
    }
    if(++reads===1) throw Object.assign(new Error("网络异常"),{status:503});
    if(reads===2) throw Object.assign(new Error("重读冲突"),{status:409,code:"CONFLICT_VERSION_MISMATCH"});
    if(reads===3) return {...view,expectedVersion:8};
    throw Object.assign(new Error("已撤权"),{status:403,code:"FORBIDDEN"});
  });
  await form.submit();
  assert.equal(form.data.retryDraft,true);
  await form.submit();
  assert.equal(writes,1);
  await form.retryDraftRead();
  assert.equal(form.data.retryDraft,true);
  assert.equal(writes,1);
  await form.retryDraftRead();
  assert.equal(form.data.retryDraft,false);
  assert.equal(form.data.action,"update");
  assert.equal(form.data.fields[0].value,"11.45");
  await form.submit();
  assert.equal(form.data.runtime,null);
  assert.equal(form.data.error,"已撤权");
  assert.deepEqual(form.data.fields,[]);
  assert.deepEqual(form.changes,{});
  assert.equal(form.data.retryDraft,false);
});

test("accepting the latest delivery mode forgets the abandoned direct address across future previews", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const mode={field_key:"picked_fulfilment",label:"配送方式",type:"multi_select",affectsFields:true,
    permission:"editable",validation:{options:["direct","destination"]},value:[]};
  const address={field_key:"direct_address",label:"直发地址",type:"short_text",permission:"editable",value:null};
  const view={sampleId:"s",instanceId:"i",activeTaskId:"task",expectedVersion:7,shared:true,
    nodeKey:"N6E_LOGISTICS",history:[],allowedActions:["submit"],fields:[mode]};
  const {form}=await setup(t,view,undefined,{});
  let written;
  const preview=async()=>{t.mock.timers.tick(260);await new Promise(resolve=>setImmediate(resolve));};
  api.flowRequest.mock.mockImplementation(async(action,input)=>{
    if(action==="workflow.currentNode") return {...view,expectedVersion:8,fields:[{...mode,value:["destination"]}]};
    if(action==="workflow.previewFields") return {fields:[mode,address]};
    if(input.expectedVersion===7) throw Object.assign(new Error("已更新"),{code:"VERSION_CONFLICT"});
    written=input.payload;
  });
  form.change(inputEvent(0,["direct"]));
  await preview();
  form.change(inputEvent(1,"旧地址"));
  await form.submit();
  assert.equal(form.data.conflicts[0].key,"picked_fulfilment");
  form.resolveConflict({currentTarget:{dataset:{key:"picked_fulfilment",latest:true}}});
  form.change(inputEvent(0,["destination","direct"]));
  await preview();
  assert.ok(!form.data.fields[1].value);
  await form.submit();
  assert.deepEqual(written,{picked_fulfilment:["destination","direct"]});
});

test("recover a conditional answer only after a fresh preview still allows the dependent field", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const question={field_key:"supplier_risk_free",label:"供应商是否无风险",type:"select",affectsFields:true,
    permission:"editable",validation:{options:["yes","no"]},value:"no"};
  const answer={field_key:"supplier_risk",label:"哪里有风险",type:"short_text",permission:"editable",required:true,value:null};
  const credentials = { field_key: "credentials_complete", label: "资质齐全", type: "select", permission: "editable", value: "yes" };
  const view = {definitionId:"standard-sample-v21", sampleId:"s",instanceId:"i",activeTaskId:"task",nodeKey:"N3_SAMPLE_AUDIT",history:[],
    allowedActions:["approve","reject"],expectedVersion:7,shared:true,fields:[question,credentials]};
  const {form} = await setup(t,view,undefined,{});
  let version = 7;
  const preview = async () => {t.mock.timers.tick(260);await new Promise(resolve=>setImmediate(resolve));};
  api.flowRequest.mock.mockImplementation(async (action,input)=>{
    if (action==="workflow.currentNode") return {...view,expectedVersion:version};
    if (action==="workflow.previewFields"){
      assert.deepEqual(input.payload,{supplier_risk_free:"yes"});
      if (version===8) throw Object.assign(new Error("已再次更新"),{code:"VERSION_CONFLICT"});
      return {fields:version===10 ? [question,credentials] : [question,answer,credentials]};
    }
    throw Object.assign(new Error("已更新"),{code:"VERSION_CONFLICT"});
  });
  form.change(inputEvent(0,"yes"));
  await preview();
  form.change(inputEvent(1,"送检待复查"));
  version=8;
  await form.submit();
  assert.equal(form.data.fields.length,2);
  await preview();
  assert.match(form.data.projectionError,/再次更新/);
  assert.ok(!Object.hasOwn(form.changes,"supplier_risk"));
  version=9;
  await form.retryProjection();
  await preview();
  assert.equal(form.data.fields[1].value,"送检待复查");
  version=10;
  await form.submit();
  await preview();
  assert.equal(form.data.fields.length,2);
  assert.ok(!Object.hasOwn(form.changes,"supplier_risk"));
});

test("qualification approval blocks negative or missing conclusions and permits return", async t => {
  const field = key => ({ field_key: key, label: key, type: "select",
    permission: "editable", validation: { options: ["yes", "no"] }, required: true });
  const {form, calls} = await setup(t, {
    nodeKey: "N3_SAMPLE_AUDIT", shared: true, allowedActions: ["approve", "reject"],
    fields: [field("supplier_risk_free"), field("credentials_complete")],
  });
  assert.match(form.data.blocked, /请确认/);
  form.change(inputEvent(0, "no"));
  form.change(inputEvent(1, "yes"));
  assert.match(form.data.blocked, /存在风险/);
  await form.submit();
  assert.equal(calls.length, 0);
  form.change(inputEvent(0, "yes"));
  form.change(inputEvent(1, "no"));
  assert.match(form.data.blocked, /资质不齐全/);
  form.choose({detail:{value:"reject"}});
  assert.equal(form.data.blocked, "");
  form.choose({detail:{value:"approve"}});
  form.change(inputEvent(1, "yes"));
  assert.equal(form.data.blocked, "");
  await form.submit();
  assert.equal(calls.length, 1);
});

test("核价不符时禁止通过，明确确认后才可审批", async t => {
  const field = {field_key:"quote_market_match", label:"报价是否符合市场价", type:"select",
    permission:"editable", validation:{options:["yes","no"]}, required:true};
  const {form,calls}=await setup(t,{nodeKey:"N4_PRE_PRICING",shared:true,
    allowedActions:["approve","reject"],fields:[field]});
  assert.match(form.data.blocked,/请确认报价/);
  form.change(inputEvent(0,"no"));
  assert.match(form.data.blocked,/不符合市场价/);
  await form.submit();
  assert.equal(calls.length,0);
  form.choose({detail:{value:"reject"}});
  assert.equal(form.data.blocked,"");
  assert.equal(form.data.hasReason,false);
  form.comment({detail:{value:"请重新核价"}});
  assert.equal(form.data.hasReason,true);
  form.choose({detail:{value:"approve"}});
  form.change(inputEvent(0,"yes"));
  assert.equal(form.data.blocked,"");
  await form.submit();
  assert.equal(calls.length,1);
});

test("产品会与专项结论使用明确按钮名称", async t => {
  const {form}=await setup(t,{nodeKey:"N5_PRODUCT_MEETING",shared:true,allowedActions:["submit"],
    fields:[{field_key:"product_decision",type:"select",permission:"editable",validation:{options:["selected","keep_sample","eliminated"]}}]});
  form.change(inputEvent(0,"eliminated"));
  assert.equal(form.data.actionLabel,"确认淘汰");
  form.change(inputEvent(0,"selected"));
  assert.equal(form.data.actionLabel,"确认定品");
});

test("legacy frozen standard flow blocks negative approval even when all required fields are filled", async t => {
  const {form,calls}=await setup(t,{
    definitionId:"standard-sample-v1",nodeKey:"N4_PRE_PRICING",shared:true,
    allowedActions:["approve","reject"],
    fields:[
      {field_key:"quote_market_match",label:"报价符合市场价",type:"select",permission:"editable",required:true,validation:{options:["yes","no"]},value:"no"},
      {field_key:"market_price",label:"市场合理价格",type:"decimal",permission:"editable",required:true,value:25},
    ],
  });
  assert.equal(form.data.missingCount,0);
  assert.match(form.data.blocked,/报价不符合市场价/);
  await form.submit();
  assert.equal(calls.length,0);
});
