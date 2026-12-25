import test from 'node:test';
import assert from 'node:assert/strict';
import { projectWorkbookFields } from '../packages/database/src/projection/workbook.ts';
import { computeFieldDiffs } from '../packages/database/src/audit/index.ts';
import {
  computeFieldPatches,
  evaluateFieldPermissions,
  parseForm,
  projectFields,
  readFieldValues,
} from '../packages/database/src/flow-fields.ts';
import type { Field, NodeConfig, FormSchema } from '../packages/database/src/flow-fields.ts';

const f = (k: string, overrides: Partial<Field> = {}): Field => ({
  field_key: k,
  label: k,
  type: 'short_text',
  storage_target: 'extra:' + k,
  excel_column_key: k,
  ...overrides,
});
const form = parseForm({
  fields: [
    f('name', { storage_target: 'column:name', validation: { required: true } }),
    f('serial', { validation: { pattern: '^[A-Z]+$' } }),
    f('tracking'),
    f('reviewer'),
    f('has_risk', { type: 'select', validation: { options: ['yes', 'no'] } }),
    f('reason', {
      conditional_rules: [
        { when: { field: 'has_risk', op: 'equals', value: 'yes' }, visible: true, required: true },
      ],
    }),
    f('buyer_contact', { storage_target: 'column:owner_id' }),
  ],
});
const node: NodeConfig = {
  node_key: 'N6B_PRICING_BOM',
  title: '核价',
  stage_code: 'pricing',
  kind: 'task',
  assignee_policy: { kind: 'owner' },
  allowed_actions: ['update', 'supplement', 'submit'],
  field_permissions: {
    name: 'editable',
    serial: 'fill_once',
    tracking: 'supplement_only',
    reviewer: 'readonly',
    has_risk: 'editable',
    reason: 'editable',
    buyer_contact: 'readonly',
  },
};
test('five permission modes reject forged input and produce conditional, typed diffs', () => {
  const before = {
    name: 'Cup',
    serial: 'CA',
    tracking: '',
    reviewer: 'private',
    has_risk: 'no',
    buyer_contact: 'SENSITIVE',
  };
  const run = (payload: Record<string, unknown>, action: 'update' | 'supplement' | 'submit') =>
    evaluateFieldPermissions(node, form, before, payload, action);
  assert.throws(() => run({ buyer_contact: 'SENSITIVE' }, 'submit'), { code: 'FIELD_HIDDEN' });
  assert.throws(() => run({ reviewer: 'changed' }, 'update'), { code: 'FIELD_READONLY' });
  assert.throws(() => run({ serial: 'CB' }, 'update'), { code: 'FIELD_LOCKED_AFTER_FILL' });
  assert.throws(
    () => evaluateFieldPermissions(node, form, { ...before, tracking: 'X' }, { tracking: 'Y' }, 'supplement'),
    { code: 'FIELD_SUPPLEMENT_ONLY' },
  );
  assert.throws(() => run({ name: 'New' }, 'supplement'), { code: 'FIELD_ACTION_FORBIDDEN' });
  assert.throws(() => run({ has_risk: 'yes' }, 'submit'), { code: 'FIELD_REQUIRED' });
  assert.throws(() => run({ reason: 'hidden' }, 'submit'), { code: 'FIELD_HIDDEN' });
  assert.throws(() => run({ name: [] }, 'update'), { code: 'FIELD_INVALID' });
  assert.throws(
    () => evaluateFieldPermissions(node, form, { ...before, serial: '' }, { serial: '123' }, 'submit'),
    { code: 'FIELD_INVALID' },
  );
  const patch = run({ tracking: 'SF123' }, 'supplement');
  assert.deepEqual(patch.field_diffs, [{ field_key: 'tracking', old_value: '', new_value: 'SF123' }]);
  assert.deepEqual(patch.extraDataPatch, { tracking: 'SF123' });
  assert.deepEqual(run({ name: 'Pot' }, 'update').sampleColumnUpdates, { name: 'Pot' });
  assert.equal(run({ has_risk: 'yes', reason: 'reviewed' }, 'submit').complete, true);
  const projected = projectFields(
    { ...node, role_permissions: { limited: { reviewer: 'hidden' } } },
    form,
    before,
    ['limited'],
  );
  assert.ok(!JSON.stringify(projected).includes('SENSITIVE'));
  assert.ok(!projected.some((f) => ['buyer_contact', 'reviewer', 'reason'].includes(f.field_key)));
});
test('cross-form measurements and parallel schedule recalculate from authoritative values', () => {
  const sourceKeys = [
    'length_mm',
    'width_mm',
    'height_mm',
    'content_weight_kg',
    'packaging_weight_kg',
    'courier_material_weight_kg',
    'packaging_days',
    'bulk_sample_days',
    'production_days',
    'testing_days',
  ];
  const a: FormSchema = {
    fields: [...sourceKeys.map((k) => f(k, { type: 'decimal' })), f('schedule_start_date', { type: 'date' })],
  };
  const b: FormSchema = {
    fields: (
      [
        'gross_weight_kg',
        'product_total_weight_kg',
        'product_volume_m3',
        'estimated_delivery_date',
        'total_schedule_days',
      ] as const
    ).map((k) => f(k, { computed: k, type: k === 'estimated_delivery_date' ? 'date' : 'decimal' })),
  };
  const good = readFieldValues([a, b], {
    extra_data: {
      length_mm: 100,
      width_mm: 200,
      height_mm: 50,
      content_weight_kg: 1.5,
      packaging_weight_kg: 0.2,
      courier_material_weight_kg: 0.3,
      packaging_days: 2,
      bulk_sample_days: 3,
      production_days: 5,
      testing_days: 1,
      schedule_start_date: '2028-02-01',
    },
  });
  const { values } = computeFieldPatches([a, b], good);
  assert.equal(values.product_volume_m3, 0.001);
  assert.equal(values.product_total_weight_kg, 1.7);
  assert.equal(values.gross_weight_kg, 2);
  assert.equal(values.total_schedule_days, 29);
  assert.equal(values.estimated_delivery_date, '2028-03-01');
  assert.equal(
    computeFieldPatches([a, b], { ...values, content_weight_kg: null }).extraDataPatch.gross_weight_kg,
    null,
  );
  assert.throws(() => parseForm({ fields: [f('x', { validation: { pattern: '(?=unsafe)' } })] }), {
    code: 'FIELD_PATTERN_INVALID',
  });
});

test('historical workbook columns intersect current visibility before exposing values or sample codes', () => {
  const template = { form, node: { ...node, node_key: 'N1_SUBMIT' } };
  const currentTask = { form, node };
  const values = { buyer_contact: 'private', name: 'Cup', tracking: ' ', serial: null };
  const create = projectWorkbookFields(template, 'batch_create', values, [], 'S1');
  assert.equal(create.values.buyer_contact, 'private');
  assert.deepEqual(create.visibleKeys, ['name', 'serial', 'tracking', 'reviewer', 'has_risk', 'buyer_contact']);
  assert.deepEqual(create.editableKeys, ['name', 'serial', 'has_risk']);
  assert.ok(!create.visibleKeys.includes('sample_code'));

  const current = projectWorkbookFields(template, 'batch_update', values, [], 'S1', currentTask);
  assert.deepEqual(current.visibleKeys, ['name', 'serial', 'tracking', 'reviewer', 'has_risk']);
  assert.deepEqual(current.editableKeys, ['name', 'has_risk']);
  assert.ok(!Object.hasOwn(current.values, 'buyer_contact'));
  assert.ok(!Object.hasOwn(current.values, 'sample_code'));

  const supplement = projectWorkbookFields(template, 'batch_supplement', values, [], 'S1');
  assert.deepEqual(supplement.editableKeys, ['has_risk']);
  assert.equal(supplement.values.sample_code, 'S1');
});

test('audit diffs compare before and after snapshots without changing field order', () => {
  assert.deepEqual(computeFieldDiffs(
    { name: 'Cup', removed: undefined, nested: { value: 1 }, same: null },
    { name: 'Pot', added: 2, nested: { value: 1 }, same: undefined },
  ), [
    { field_key: 'name', old_value: 'Cup', new_value: 'Pot' },
    { field_key: 'added', old_value: null, new_value: 2 },
  ]);
});

test('warehouse and both BOM forms expose required branch fields without accepting hidden values', async () => {
  const { readFile } = await import('node:fs/promises');
  const sql = await readFile(new URL('../packages/database/src/sql/011_flow_preset.sql', import.meta.url), 'utf8');
  const frozen = parseForm(JSON.parse(sql.split('$json$')[1]));
  function preset(key: string): NodeConfig {
    const line = sql.split('\n').find(line => line.trim().startsWith(`{"node_key":"${key}"`));
    assert.ok(line);
    return JSON.parse(line.trim().replace(/,$/, ''));
  }
  const logistic = preset('N6E_LOGISTICS');
  const fields = (values: Record<string, unknown>) => projectFields(logistic, frozen, values);
  assert.equal(fields({}).find(f => f.field_key === 'picked_fulfilment')?.affectsFields, true);
  const draft = { picked_fulfilment: 'destination', courier_material_weight_kg: 1, courier_material_fee: 0 };
  const branch = fields(draft).filter(f => f.required && !Object.hasOwn(draft, f.field_key));
  assert.deepEqual(branch.map(f => f.field_key), [
    'destination_address', 'destination_linehaul_fee', 'unloading_fee', 'inbound_fee', 'storage_fee', 'outbound_fee',
  ]);
  const submit = (values: Record<string, unknown>) =>
    evaluateFieldPermissions(logistic, frozen, {}, values, 'submit');
  assert.throws(() => submit(draft), /目的仓地址/);
  const full = { ...draft, ...Object.fromEntries(branch.map(f => [f.field_key, f.type === 'decimal' ? 0 : '测试仓'])) };
  assert.ok(submit(full).complete);
  assert.throws(() => submit({ ...full, picked_fulfilment: 'direct' }), { code: 'FIELD_HIDDEN' });
  assert.ok(submit({ ...draft, picked_fulfilment: 'direct', direct_address: '测试工厂' }).complete);
  for (const [key, prefix] of [['N6A_BUYER_DETAIL', 'buyer'], ['N6B_PRICING_BOM', 'pricing']]) {
    const text = projectFields(preset(key), frozen, { [prefix + '_bom_format']: 'text' });
    assert.ok(text.some(f => f.field_key === prefix + '_bom_lines' && f.required));
    assert.ok(!text.some(f => f.field_key === prefix + '_bom_file'));
  }
});

test('V2.1 accepts the entered unit price without a BOM or calculated totals, legacy keeps its template', async () => {
  const { readFile } = await import('node:fs/promises');
  const { decodeFlowContexts } = await import('../packages/database/src/flow-runtime/context.ts');
  const { selectionPlan } = await import('../packages/database/src/selection-plan.ts');
  const sql = await readFile(new URL('../packages/database/src/sql/011_flow_preset.sql', import.meta.url), 'utf8');
  const snapshot = parseForm(JSON.parse(sql.split('$json$')[1]));
  const nodeKey = 'N6B_PRICING_BOM';
  const line = sql.split('\n').find(s => s.trim().startsWith('{"node_key":"' + nodeKey + '"'));
  assert.ok(line);
  const node = JSON.parse(line.trim().replace(/,$/, ''));
  const state = { activeNodes: [nodeKey], completedNodes: [] };
  const contexts = {
    instances: [{id:'i',sample_id:'s',version_id:'v',state,current_node_key:nodeKey,status:'active'}],
    versions: [{id:'v',definition_id:'standard-sample-v21',graph:{nodes:[node,{...node,node_key:'END',kind:'end'}],transitions:[{from:nodeKey,to:'END'}]}}],
    forms: [{id:'standard-sample-form/1',snapshot}],
    samples: [{id:'s',version:1,status:'open',owner_id:null,category_id:null,extra_data:{}}],
    tasks: [{id:'t',instance_id:'i',node_id:nodeKey,assignee_user_id:'user',assignee_role_id:null,status:'active'}],
    categoryPaths: [],
  };
  const [current] = decodeFlowContexts(contexts);
  const fields = current.forms.get(node.form_version_id)!.fields;
  assert.ok(!fields.some(f => f.computed || f.field_key === 'final_price' || f.field_key === 'buyer_bom_lines'));
  const payload = { pricing_guidance_price: 13.5 };
  const plan = selectionPlan({
    contexts, actor: {userId:'user',clientScope:'web'},roleIds:['warehouse_manager'],
    permissions:['sample:list:view','workflow:node:submit'], history:[],
  }, {sampleId:'s',nodeKey,actionType:'submit',expectedVersion:1,payload});
  assert.deepEqual(plan.extra, {});
  assert.deepEqual(plan.values, payload);
  contexts.versions[0].definition_id = 'standard-sample-v1';
  assert.equal(decodeFlowContexts(contexts)[0].forms.get(node.form_version_id), snapshot);
});

test('workbook alignment publishes conditional forms and a shared adjustable schedule', async () => {
  const { readFile } = await import('node:fs/promises');
  const sql = await readFile(new URL('../packages/database/src/sql/100_workbook_alignment.sql', import.meta.url), 'utf8');
  const schema = parseForm({ fields: JSON.parse(sql.split('$fields$')[1]) });
  const nodes: NodeConfig[] = JSON.parse(sql.split('$nodes$')[1].replaceAll('@workbook_form@','standard-sample-form/3'));
  const node = (key: string) => nodes.find(n => n.node_key === key)!;
  const fields = (key: string, values: Record<string, unknown>) => projectFields(node(key), schema, values);
  assert.ok(fields('N1_SUBMIT', {buyer_bom_format:'text'}).some(f=>f.field_key==='buyer_bom_lines' && !f.required));
  assert.ok(fields('N6A_BUYER_DETAIL', {buyer_bom_format:'file'}).some(f=>f.field_key==='buyer_bom_file' && f.required));
  assert.ok(fields('N6E_LOGISTICS', {picked_fulfilment:['direct','destination']}).some(f=>f.field_key==='direct_address' && f.required));
  assert.ok(fields('N6E_LOGISTICS', {picked_fulfilment:['direct','destination']}).some(f=>f.field_key==='destination_address' && f.required));
  assert.ok(fields('N6B_PRICING_BOM', {}).some(f=>f.field_key==='inspection_days' && f.permission==='editable' && !f.required));
  assert.ok(fields('N6C_QC_AUDIT', {}).some(f=>f.field_key==='inspection_days' && f.required));
  const values = computeFieldPatches([schema], {
    content_weight_kg: 2, packaging_weight_kg: .5, courier_material_weight_kg: .2,
    design_days: 3, sample_days: 5, inspection_days: 4, packaging_days: 2, bulk_sample_days: 1,
    production_days: 10, testing_days: 2, oa_contract_payment_days: 4, transport_days: 3,
    schedule_buffer_days: 1, schedule_start_date: '2026-12-20',
  }).values;
  assert.equal(values.product_total_weight_kg, 2.5);
  assert.equal(values.gross_weight_kg, 2.7);
  assert.equal(values.total_schedule_days, 31);
  assert.equal(values.estimated_delivery_date, '2027-01-20');
  const { decodeFlowContexts } = await import('../packages/database/src/flow-runtime/context.ts');
  const { canSkip } = await import('../packages/database/src/flow-runtime/selection.ts');
  const { selectionPlan } = await import('../packages/database/src/selection-plan.ts');
  const makeContext = (nodeKey: string) => ({
    instances: [{id:'i',sample_id:'s',version_id:'v',state:{activeNodes:[nodeKey],completedNodes:[]},current_node_key:nodeKey,status:'active'}],
    versions: [{id:'v',definition_id:'standard-sample-v21',graph:{nodes,transitions:[
      {from:'N5_PRODUCT_MEETING',to:'SELECTED_FORK',when:{op:'equals' as const,field:'product_decision',value:'selected'}},
      {from:'SELECTED_FORK',to:'N6A_BUYER_DETAIL'},
    ]}}],
    forms: [{id:'standard-sample-form/3',snapshot:schema}],
    samples: [{id:'s',version:1,status:'active',owner_id:'buyer',category_id:null,extra_data:{}}],
    tasks: [{id:'t',instance_id:'i',node_id:nodeKey,assignee_user_id:'user',assignee_role_id:null,status:'active'}],
    categoryPaths: [] as [string,string[]][],
  });
  const [frozen] = decodeFlowContexts(makeContext('N3_SAMPLE_AUDIT'));
  const audit = frozen.nodes.get('N3_SAMPLE_AUDIT')!;
  const frozenForm = frozen.forms.get(audit.form_version_id!)!;
  const reason = (answer: string) => projectFields(audit, frozenForm, {supplier_risk_free:answer})
    .find(f => f.field_key === 'risk_reason');
  assert.equal(reason('yes'), undefined);
  assert.equal(reason('no')?.required, true);
  const snapshot = (nodeKey: string) => ({
    contexts: makeContext(nodeKey), actor: {userId:'user',clientScope:'web' as const},
    roleIds:['warehouse_manager'], permissions:['sample:list:view','workflow:node:submit'], history:[],
  });
  const { selectionView } = await import('../packages/database/src/selection-plan.ts');
  for (const key of ['N6E_LOGISTICS','N7_EXEC_OFFICE']) {
    const current = snapshot(key);
    const inputs = {
      design_days: 3, sample_days: 5, inspection_days: 4, packaging_days: 2, bulk_sample_days: 1,
      production_days: 10, testing_days: 2, oa_contract_payment_days: 4, transport_days: 3,
      schedule_buffer_days: 1, schedule_start_date: '2026-12-20',
    };
    current.contexts.samples[0].extra_data = inputs;
    const visible = selectionView(current,key).fields;
    for (const field of visible.filter(f=>Object.hasOwn(inputs,f.field_key))) assert.equal(field.affectsFields,true,field.field_key);
    const preview = selectionView(current,key,{
      sampleId:'s',nodeKey:key,actionType:'submit',expectedVersion:1,payload:{transport_days:5},
    });
    const get = (fieldKey:string) => preview.fields.find(f=>f.field_key===fieldKey)?.value;
    assert.equal(get('total_schedule_days'),33);
    assert.equal(get('estimated_delivery_date'),'2027-01-22');
    assert.equal(inputs.transport_days,3);
  }
  const selected = selectionPlan(snapshot('N5_PRODUCT_MEETING'), {
    sampleId:'s',nodeKey:'N5_PRODUCT_MEETING',actionType:'submit',expectedVersion:1,
    payload:{product_decision:'selected'},
  });
  assert.match(String(selected.values.schedule_start_date), /^\d{4}-\d{2}-\d{2}$/);
  const [specialty] = decodeFlowContexts(makeContext('N6E_LOGISTICS'));
  assert.equal(canSkip(specialty, 'N6E_LOGISTICS', ['warehouse_manager']), false);
  assert.throws(() => selectionPlan(snapshot('N6B_PRICING_BOM'), {
    sampleId:'s',nodeKey:'N6B_PRICING_BOM',actionType:'submit',expectedVersion:1,payload:{},
  }), /请先完成买手 BOM/);
});
