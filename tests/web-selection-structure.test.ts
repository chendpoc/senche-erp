import assert from "node:assert/strict";
import test from "node:test";
import {
  createNode,
  type WorkflowDraft,
} from "../apps/web/src/admin/config-model.ts";
import {
  canInsert,
  deleteStep,
  diagram,
  insertStep,
  setStepKind,
  members,
  selectionRows,
  validateStructure,
} from "../apps/web/src/admin/flow-structure.ts";

function sample(): WorkflowDraft {
  const keys = [
    "N1_SUBMIT",
    "N2_WAREHOUSE_IN",
    "N3_SAMPLE_AUDIT",
    "N4_PRE_PRICING",
    "END",
  ];
  return {
    nodes: keys.map((key, i) => ({
      ...createNode(i === 0 ? "start" : i === 4 ? "end" : "task", []),
      node_key: key,
    })),
    transitions: keys.slice(1).map((to, i) => ({ from: keys[i], to })),
  };
}
test("保护建档收样资质审核顺序，插删后恢复原流向", () => {
  for (const parallel of [true, false]) {
    const d = sample();
    assert.equal(canInsert(d, 0), false);
    assert.throws(() => insertStep(d, 1, parallel));
    const key = insertStep(d, 2, parallel);
    assert.equal(diagram(d, false).nodes.length, 6);
    if (parallel) {
      assert.equal(members(d, key).length, 2);
      assert.equal(
        diagram(d, false).nodes.find((n) => n.id === key)?.data.formName,
        "已关联 0/2 项",
      );
    }
    assert.ok(
      validateStructure(d, [], { warehouse_manager: 0 }).some((i) =>
        i.message.includes("没有在职成员"),
      ),
    );
    deleteStep(d, key);
    assert.equal(d.nodes.length, 5);
    assert.deepEqual(
      members(d, "N3_SAMPLE_AUDIT").map((n) => n.node_key),
      ["N4_PRE_PRICING"],
    );
  }
});
test("只读图不展示插入和留样恢复连线，校验拒绝悬空分支", () => {
  const d = sample();
  d.nodes.push({ ...createNode("decision", []), node_key: "END_KEEP" });
  d.transitions.push({ from: "END_KEEP", to: "END" });
  const scene = diagram(d, true);
  assert.ok(
    scene.edges.every((e) => !e.data.insert && e.source !== "END_KEEP"),
  );
  assert.ok(
    validateStructure(d, [], {}).some(
      (i) => i.nodeKey === "END_KEEP" && i.message.includes("出口"),
    ),
  );
});

test("并行专项仍在活动列表时按实例完成记录计数，退回后重新计算", () => {
  const d = sample();
  const key = insertStep(d, 2, true);
  const tasks = members(d, key);
  for (const task of tasks) Object.assign(task, { state: "current" });
  const progress = (completedNodes: string[]) =>
    diagram({ ...d, completedNodes }, true).nodes.find((n) => n.id === key)?.data;
  const one = progress([tasks[0].node_key, "N1_SUBMIT"]);
  assert.equal(one?.state, "current");
  assert.equal(one?.formName, "已齐套 1/2 项");
  assert.equal(progress([])?.formName, "已齐套 0/2 项");
});

test("收样和质检各选独立模板，关联表单不可与模板重复", () => {
  const d = sample();
  const n = d.nodes[1];
  n.form_version_id = "main";
  n.receipt_form_version_id = "receipt";
  n.inspection_form_version_id = "inspect";
  n.form_bindings = [{ scope: "sample", title: "包装资料", form_version_id: "pack", role_id: "internal_buyer", required: true }];
  const forms = ["main", "receipt", "inspect", "pack"].map((id) => ({
    id, name: id, number: 1, snapshot: { fields: [
      {field_key: "note", label: "说明", type: "short_text" as const, storage_target: "extra:note", excel_column_key: "note"}
    ] }
  }));
  const problems = () => validateStructure(d, forms, {}).filter((i) => i.nodeKey === n.node_key);
  assert.deepEqual(problems(), []);
  n.inspection_form_version_id = "pack";
  assert.match(problems()[0].message, /重复/);
  n.inspection_form_version_id = "inspect";
  forms[2].snapshot.fields[0].storage_target = "column:name";
  assert.match(problems()[0].message, /收样和质检/);
  n.receipt_form_version_id = "removed";
  assert.match(problems()[0].message, /已发布/);
});

test("列表按流转顺序展示新步骤、专项成员及汇合，留样恢复路径不重复", () => {
  const draft = sample();
  const index = draft.transitions.findIndex((edge) => edge.from === "N3_SAMPLE_AUDIT");
  const task = insertStep(draft, index, false);
  const fork = insertStep(draft, index, true);
  const children = members(draft, fork);
  const join = members(draft, children[0].node_key)[0].node_key;
  const rows = selectionRows(draft);
  assert.deepEqual(
    rows.map((row) => row.node.node_key),
    ["N1_SUBMIT", "N2_WAREHOUSE_IN", "N3_SAMPLE_AUDIT", fork,
      ...children.map((child) => child.node_key), join, task, "N4_PRE_PRICING", "END"],
  );
  assert.ok(rows.filter((row) => row.group === fork).every((row) => row.depth === 1));
  draft.transitions.push({ from: "N4_PRE_PRICING", to: "N1_SUBMIT", rework: true });
  assert.equal(selectionRows(draft).length, draft.nodes.length);
});

test("顺序审核退回上一个步骤，插删前置步骤同步退回目标", () => {
  const draft = sample();
  const key = insertStep(draft, 2, false);
  const step = draft.nodes.find(n => n.node_key === key)!;
  setStepKind(draft, step, "approval");
  const target = () => draft.transitions.find(e => e.from === key && e.rework)?.to;
  assert.deepEqual(step.allowed_actions, ["approve", "reject"]);
  assert.equal(target(), "N3_SAMPLE_AUDIT");
  for (const parallel of [false, true]) {
    const index = draft.transitions.findIndex(e => e.to === key && !e.rework);
    const prior = insertStep(draft, index, parallel);
    assert.equal(target(), prior);
    deleteStep(draft, prior);
    assert.equal(target(), "N3_SAMPLE_AUDIT");
  }
  setStepKind(draft, step, "task");
  assert.deepEqual(step.allowed_actions, ["submit"]);
  assert.equal(target(), undefined);
});
