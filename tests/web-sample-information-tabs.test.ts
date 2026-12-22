import assert from "node:assert/strict";
import test from "node:test";
import {
  informationField,
  informationGroupTitle,
  informationTabs,
} from "../apps/web/src/admin/sample-information-tabs.ts";
import type { WorkflowView } from "../apps/web/src/admin/model.ts";
import type { ReviewStage } from "../packages/utils/src/workflow-stage.ts";

function node(id: string, actionable = false, display = true): ReviewStage {
  return {
    id,
    title: id,
    status: actionable ? "active" : "completed",
    display,
    actions: [],
    extraFormRefs: [],
    statusLabel: "已完成",
    missing: [],
    next: [],
    actionable,
    hasDetails: true,
    rounds: 1,
  };
}

const workflow: WorkflowView = {
  sampleId: "sample",
  instanceId: "instance",
  expectedVersion: 1,
  currentNodeKey: "N4_PRE_PRICING",
  nodeKey: "N4_PRE_PRICING",
  title: "核价初筛",
  status: "active",
  fields: [],
  allowedActions: ["submit"],
  activeNodes: [
    {
      nodeKey: "N6D_DESIGN",
      title: "设计",
      status: "active",
      selectable: false,
    },
    { nodeKey: "N6B_PRICING_BOM", title: "核价", status: "ready" },
  ],
};

test("业务信息固定顺序合并两次核价，保留自定义阶段，同时过滤不可见与终态", () => {
  const infos = [
    node("N6B_PRICING_BOM", true),
    node("N6D_DESIGN"),
    node("N4_PRE_PRICING"),
    node("N3_SAMPLE_AUDIT"),
    node("custom"),
    { ...node("node_legal", true), informationTab: "qualification" },
    node("hidden", false, false),
    node("END"),
  ];
  const tabs = informationTabs({
    ...workflow,
    overview: {
      id: "sample",
      instanceId: "instance",
      expectedVersion: 1,
      infos,
      forms: {},
      definitionVersionId: "v1",
      definitionNumber: 1,
      historyPage: 1,
      hasMoreHistory: false,
      blind: false,
      archived: false,
      summary: "进行中",
    },
  });
  assert.deepEqual(
    tabs.map((tab) => tab.title),
    [
      "样品基础信息","工厂基础信息","核价与 BOM","品控","验厂","设计","仓配","下单",
    ],
  );
  assert.deepEqual(
    tabs.filter(tab => tab.nodes.some(n => n.key === "node_legal")).map(t => t.key),
    ["qualification"],
  );
  assert.ok(tabs.find(t => t.key === "basic")?.nodes.some(n => n.key === "custom"));
  const pricing = tabs.find((tab) => tab.key === "pricing")!;
  assert.deepEqual(
    pricing.nodes.map((n) => n.key),
    ["N4_PRE_PRICING", "N6B_PRICING_BOM"],
  );
  assert.equal(pricing.pending, 1);
  assert.equal(
    tabs.some((tab) =>
      tab.nodes.some((node) => node.key === "hidden" || node.key === "END"),
    ),
    false,
  );
});

test("个人视图保留八个标签，只允许已授权的活动节点办理", () => {
  const tabs = informationTabs(workflow);
  assert.equal(tabs.length, 8);
  const pricing = tabs.find((tab) => tab.key === "pricing")!;
  assert.equal(pricing.pending, 1);
  assert.equal(
    pricing.nodes.find((n) => n.key === "N6B_PRICING_BOM")?.selectable,
    true,
  );
  assert.equal(
    tabs.some((tab) => tab.nodes.some((n) => n.key === "N6D_DESIGN")),
    false,
  );
});

test("独立归类核价与共享排期字段", () => {
  assert.equal(
    informationField("qualification", "N4_PRE_PRICING", "market_price"),
    false,
  );
  assert.equal(
    informationField("qualification", "N4_PRE_PRICING", "buyer_bom_file"),
    false,
  );
  assert.equal(
    informationField("pricing", "N4_PRE_PRICING", "buyer_bom_file"),
    true,
  );
  assert.equal(
    informationField("basic", "N6A_BUYER_DETAIL", "buyer_bom_quote"),
    false,
  );
  assert.equal(
    informationField("schedule", "N6A_BUYER_DETAIL", "production_days"),
    true,
  );
  assert.equal(
    informationField("basic", "N6A_BUYER_DETAIL", "production_days"),
    true,
  );
});

test("历史标准节点和自定义资料也归入八个标签", () => {
  const legacy = {
    ...workflow,
    activeNodes: [
      { nodeKey: "N5_SELECTED_CONFIRM", title: "定品", status: "active" },
      { nodeKey: "N9_BULK_AND_OA", title: "大货样", status: "ready" },
      { nodeKey: "N9_QC_SEAL", title: "封样", status: "ready" },
      { nodeKey: "N9_OA_SYNC", title: "OA", status: "ready" },
      { nodeKey: "custom-1", title: "自定义", status: "active" },
    ],
  };
  const tabs = informationTabs(legacy);
  assert.equal(tabs.length, 8);
  assert.deepEqual(
    tabs.find((tab) => tab.key === "product")?.nodes.map((n) => n.key),
    ["N9_BULK_AND_OA"],
  );
  assert.equal(
    tabs.find((tab) => tab.key === "order")?.nodes[0].key,
    "N9_OA_SYNC",
  );
  assert.equal(
    tabs.find((tab) => tab.key === "basic")?.nodes.some(n=>n.key==="custom-1"),
    true,
  );
});

test("自建步骤在排期分类保留原始标题和自定义字段", () => {
  assert.equal(informationGroupTitle("schedule", "node_legal", "法务审核"), "法务审核");
  assert.equal(informationField("schedule", "node_legal", "field_notes"), true);
});
