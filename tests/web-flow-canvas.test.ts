import assert from 'node:assert/strict';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { flowCanvasDefaults, flowNodeKind } from '../packages/constants/src/workflow.ts';
import { compileBrowserScripts } from '../apps/web/build.ts';

const assets = await compileBrowserScripts();

function browser() {
  return createContext({
    SencheWeb: { flowCanvasDefaults, flowNodeKind },
    SencheX6: { Graph: class {} },
    structuredClone,
    window: {},
    document: {},
  });
}

test('X6 bundle stays separate and canvas models preserve draft positions and route semantics', () => {
  assert.ok(assets.x6.includes('SencheX6'));
  assert.ok(assets.flow.length < assets.x6.length / 10);
  const context = browser();
  runInContext(assets.flow, context);
  context.draft = {
    nodes: [
      { node_key: 'start', title: '开始', kind: 'start', layout: { x: 120, y: 160 } },
      { node_key: 'review', title: '复核', kind: 'approval' },
    ],
    transitions: [
      { from: 'start', to: 'review', rework: true },
      { from: 'start', to: 'review', fallback: true },
    ],
  };
  const model = runInContext('flowCanvasModels(draft)', context);
  assert.deepEqual(model.nodes.map(node => [node.id, node.x, node.y]), [
    ['start', 120, 160],
    ['review', flowCanvasDefaults.originX + flowCanvasDefaults.columnWidth, flowCanvasDefaults.originY],
  ]);
  assert.deepEqual(model.edges.map(edge => [edge.label, edge.rework]), [['退回', true], ['默认', false]]);
});

test('canvas edits save cloned drafts through the existing versioned API', async () => {
  const context = browser();
  runInContext(assets.flow, context);
  context.testDesign = {
    id: 'flow', name: 'Flow', version: 7, state: 'draft',
    draft: { nodes: [{ node_key: 'start', title: '开始', kind: 'start' }], transitions: [] },
  };
  runInContext('designs = [testDesign]; selectedDesign = "flow";', context);
  const writes: Record<string, unknown>[] = [];
  let refreshed = 0;
  context.flowApi = { workflowSaveDraft: async args => { writes.push(args[0]); } };
  runInContext('renderDesign = async () => { testRefreshed(); }', context);
  context.testRefreshed = () => { refreshed++; };
  await runInContext('saveFlowCanvas(draft => { draft.nodes[0].layout = { x: 240, y: 280 }; })', context);
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(writes[0])), {
    definitionId: 'flow', name: 'Flow', expectedVersion: 7,
    draft: { nodes: [{ node_key: 'start', title: '开始', kind: 'start', layout: { x: 240, y: 280 } }], transitions: [] },
  });
  assert.equal(context.testDesign.draft.nodes[0].layout, undefined);
  assert.equal(refreshed, 1);
});
