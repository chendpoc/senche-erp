import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultDiagram, diagramNodeView, editNode, linkProblem, makeNode, nodeHorizontalLimits, nodeTitle, placeNode, readDiagram, readSavedDiagram, removeNode, type Diagram } from './diagram.ts';

test('built-in diagram loads with all nodes and links and can rename without changing identity', () => {
  assert.deepEqual(readDiagram(JSON.parse(JSON.stringify(defaultDiagram))).nodes.map(node => node.id), defaultDiagram.nodes.map(node => node.id));
  const edited = editNode(defaultDiagram, 'pricing', { title: '报价复核', subtitle: '检查核定报价' });
  assert.equal(nodeTitle(edited.nodes.find(node => node.id === 'pricing')!), '报价复核');
  assert.equal(edited.links, defaultDiagram.links);
  assert.equal(nodeTitle(defaultDiagram.nodes.find(node => node.id === 'pricing')!), '核价');
});

test('editing rejects duplicates, self-links, missing endpoints and right-to-left links', () => {
  assert.equal(linkProblem(defaultDiagram, 'received', 'confirmed'), '');
  assert.match(linkProblem(defaultDiagram, 'created', 'inbound'), /已存在/);
  assert.match(linkProblem(defaultDiagram, 'created', 'created'), /另一个/);
  assert.match(linkProblem(defaultDiagram, 'created', 'deleted'), /画布/);
  assert.match(linkProblem(defaultDiagram, 'confirmed', 'created'), /右侧/);
  assert.throws(() => readDiagram({ ...defaultDiagram, links: [{ from: 'confirmed', to: 'created' }] }), /右侧/);
});

test('moving a connected node keeps left-to-right distances, then deleting it removes only its edges', () => {
  const custom = makeNode(defaultDiagram);
  const inserted: Diagram = { nodes: [...defaultDiagram.nodes, custom], links: [...defaultDiagram.links, { from: 'confirmed', to: custom.id }] };
  const moved = placeNode(inserted, custom.id, { x: 0, y: 300 });
  assert.notEqual(moved.nodes.at(-1)?.x, 0);
  assert.equal(moved.nodes.at(-1)?.y, 300);
  assert.doesNotThrow(() => readDiagram(moved));
  assert.deepEqual(removeNode(moved, custom.id), defaultDiagram);
});

test('a connected node uses the same movement bounds and reduced spacing as new links', () => {
  const range = nodeHorizontalLimits(defaultDiagram, 'pricing');
  assert.deepEqual(range, { min: 357, max: 454 });
  const moved = placeNode(defaultDiagram, 'pricing', { x: 600, y: 340 });
  assert.equal(moved.nodes.find(node => node.id === 'pricing')?.x, range.max);
  assert.equal(moved.nodes.find(node => node.id === 'pricing')?.y, 340);
  assert.doesNotThrow(() => readDiagram(moved));

  const n1 = { ...defaultDiagram.nodes[0], x: 0 };
  const n2 = { ...defaultDiagram.nodes[1], x: 156 };
  assert.equal(linkProblem({ nodes: [n1, n2], links: [] }, n1.id, n2.id), '');
  assert.match(linkProblem({ nodes: [n1, { ...n2, x: 155 }], links: [] }, n1.id, n2.id), /间距/);
});

test('an empty canvas can be saved, and invalid node shapes or blank titles fail save validation', () => {
  assert.deepEqual(readDiagram({ nodes: [], links: [] }), { nodes: [], links: [] });
  assert.throws(() => readDiagram(editNode(defaultDiagram, 'pricing', { title: ' ' })), /名称/);
  assert.throws(() => readDiagram({ nodes: [{ id: 'not-valid', x: 1, y: 2 }], links: [] }), /名称/);
});

test('old saved diagrams gain the order lane without changing renamed or moved nodes', () => {
  let legacy = defaultDiagram;
  for (const node of defaultDiagram.nodes.filter(node => node.id.startsWith('order'))) legacy = removeNode(legacy, node.id);
  legacy = editNode(placeNode(legacy, 'confirmed', { x: 1290, y: 82 }), 'confirmed', { title: '评审确认' });
  const extended = readSavedDiagram(legacy);
  assert.deepEqual(extended.nodes.slice(0, legacy.nodes.length), readDiagram(legacy).nodes);
  assert.deepEqual(extended.links.slice(0, legacy.links.length), legacy.links);
  assert.doesNotThrow(() => readDiagram(extended));
  assert.deepEqual(readSavedDiagram(extended), readDiagram(extended));
  const empty = { nodes: [], links: [] };
  assert.deepEqual(readSavedDiagram(empty), empty);
});

test('v2 diagrams fold stock ordering steps into the milestone while retaining customized nodes and links', () => {
  const custom = makeNode(defaultDiagram);
  const titled = editNode(editNode(defaultDiagram, 'orderPrepare', { title: '完善五类资料' }), 'orderDraft', { title: '新增订货记录' });
  const legacy = {
    templateRevision: 2,
    nodes: [...titled.nodes,
      { id: 'orderReview', x: 1502, y: 126 },
      { id: 'orderSend', x: 1668, y: 126 },
      { id: 'orderHistory', x: 1834, y: 160, title: '订货归档' },
      { ...custom, x: 2031 },
    ],
    links: [...titled.links,
      { from: 'orderDraft', to: 'orderReview' },
      { from: 'orderReview', to: 'orderSend' },
      { from: 'orderSend', to: 'orderHistory' },
      { from: 'orderReview', to: custom.id },
    ],
  };
  const migrated = readSavedDiagram(legacy);
  assert.equal(nodeTitle(migrated.nodes.find(node => node.id === 'orderPrepare')!), '完善详细信息');
  assert.equal(nodeTitle(migrated.nodes.find(node => node.id === 'orderDraft')!), '订货');
  const review = migrated.nodes.find(node => node.id === 'orderReview')!;
  assert.equal(diagramNodeView(review, undefined, false).status, '自定义');
  assert.equal(nodeTitle(review), '专人审核');
  assert.equal(migrated.nodes.some(node => node.id === 'orderSend'), false);
  assert.equal(readSavedDiagram(legacy, { orderSend: 'template-one' }).nodes.some(node => node.id === 'orderSend'), true);
  assert.equal(nodeTitle(migrated.nodes.find(node => node.id === 'orderHistory')!), '订货归档');
  assert.deepEqual(migrated.links, [...titled.links, { from: 'orderReview', to: custom.id }]);
  assert.deepEqual(readSavedDiagram({ ...migrated, templateRevision: 3 }), migrated);
});

test('a saved diagram with intentionally removed ordering nodes stays as edited', () => {
  const edited = removeNode(removeNode(defaultDiagram, 'orderDraft'), 'orderPrepare');
  assert.deepEqual(readSavedDiagram({ ...edited, templateRevision: 2 }).nodes.map(node => node.id), edited.nodes.map(node => node.id));
  assert.deepEqual(readSavedDiagram({ ...edited, templateRevision: 3 }).nodes.map(node => node.id), edited.nodes.map(node => node.id));
});
