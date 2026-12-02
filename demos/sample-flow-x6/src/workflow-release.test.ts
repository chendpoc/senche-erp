import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseRoute, nodeActions, nodeForm, parseDefinition, validatePublished } from '../../../cloudfunctions/sencheWarehouse/workflow/definition.ts';
import { defaultDiagram, editNode, linkProblem, placeNode, readDiagram, setNodeKind, type Diagram } from './diagram.ts';
import type { FormSchema } from './form-designer/schema.ts';
import { buildWorkflowRelease, workflowReleaseJson } from './workflow-release.ts';

const library = { templates: [], archivedIds: [] };

function pilot(): Diagram {
  return {
    nodes: [
      { id: 'created', kind: 'start', x: 0, y: 0 },
      { id: 'review', kind: 'group', x: 180, y: 0 },
      { id: 'quality', kind: 'lane', parentId: 'review', x: 180, y: 90 },
      { id: 'pricing', kind: 'lane', parentId: 'review', x: 180, y: 180 },
      { id: 'decision', kind: 'decision', x: 360, y: 0 },
      { id: 'confirmed', kind: 'end', x: 540, y: 0 },
      { id: 'eliminated', kind: 'end', x: 540, y: 90 },
      { id: 'inbound', kind: 'reference', x: 180, y: -90 },
    ],
    links: [
      { from: 'created', to: 'review' }, { from: 'created', to: 'inbound' }, { from: 'review', to: 'decision' },
      { from: 'decision', to: 'confirmed', route: 'choice', field: 'outcome', value: 'confirmed', label: '转为确认' },
      { from: 'decision', to: 'eliminated', route: 'fallback', label: '转为淘汰' },
    ],
  };
}

test('configured X6 drawing exports the same release definition consumed by the CloudBase workflow', () => {
  const drawing = editNode(pilot(), 'pricing', { title: '报价复核' });
  const customForm: FormSchema = {
    id: 'quote-review', schemaVersion: 1, title: '报价复核表', description: '', fields: [
      { type: 'number', id: 'final-price', key: 'finalPrice', label: '核定单价', min: 0, required: true, width: 'full' },
    ],
  };
  const json = workflowReleaseJson(drawing, { ...library, templates: [customForm] }, { pricing: customForm.id });
  const definition = parseDefinition(JSON.parse(json));
  assert.doesNotThrow(() => validatePublished(definition));
  assert.equal(definition.nodes.find(node => node.id === 'pricing')?.title, '报价复核');
  assert.deepEqual(definition.nodes.filter(node => node.parentId === 'review').map(node => node.id), ['quality', 'pricing']);
  assert.equal(definition.nodes.some(node => node.id === 'inbound'), false);
  assert.equal(definition.transitions.some(edge => edge.to === 'inbound'), false);
  assert.deepEqual(nodeForm(definition, definition.nodes.find(node => node.id === 'pricing')!), customForm);
  assert.equal(nodeForm(definition, definition.nodes.find(node => node.id === 'created')!), null);
  assert.equal(chooseRoute(definition, 'decision', { outcome: 'confirmed' })?.title, '转为确认');
  assert.equal(chooseRoute(definition, 'decision', { outcome: 'eliminated' })?.to, 'eliminated');
});

test('business export rejects unconfigured and unpublishable work and respects explicit no-form binding', () => {
  assert.throws(() => buildWorkflowRelease(defaultDiagram, library, {}), /节点类型/);
  assert.throws(() => buildWorkflowRelease(pilot(), library, { pricing: 'deleted-form' }), /不可用/);
  assert.throws(() => buildWorkflowRelease(pilot(), library, { pricing: 'retained-design' }), /附件字段/);
  assert.throws(() => buildWorkflowRelease(pilot(), library, { decision: '' }), /选择起点表单/);
  assert.throws(() => buildWorkflowRelease(pilot(), { templates: [], archivedIds: ['sample-pricing'] }, {}), /已归档/);
  assert.equal(buildWorkflowRelease(pilot(), library, { pricing: '' }).portableForms?.some(form => form.nodeId === 'pricing'), false);

  const wrongParent = setNodeKind(pilot(), 'review', 'task');
  assert.equal(wrongParent.nodes.find(node => node.id === 'quality')?.parentId, undefined);
  assert.throws(() => buildWorkflowRelease(wrongParent, library, {}), /归属无效/);
});

test('return lines persist and generate explicit runtime actions while keeping normal links left-to-right', () => {
  const drawing = pilot();
  const ends = drawing.links.slice(-2).map(link => ({ from: link.from, to: link.to, route: 'action' as const }));
  const rework = { from: 'decision', to: 'review', label: '退回审核', route: 'action' as const, rework: true };
  assert.match(linkProblem(drawing, rework.from, rework.to), /右侧/);
  assert.equal(linkProblem(drawing, rework.from, rework.to, true), '');
  const edited = { ...drawing, links: [...drawing.links.slice(0, -2), ...ends, rework] };
  const parsed = readDiagram(JSON.parse(JSON.stringify(edited)));
  assert.deepEqual(parsed.links.at(-1), rework);
  assert.doesNotThrow(() => readDiagram(placeNode(parsed, 'decision', { x: -20, y: 100 })));
  const definition = buildWorkflowRelease(parsed, library, { decision: '' });
  assert.deepEqual(nodeActions(definition, 'decision').filter(action => action.edge.rework).map(action => action.value), ['decision-review']);
  assert.equal(chooseRoute(definition, 'decision', { action: 'decision-review' })?.to, 'review');
});
