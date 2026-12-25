import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canWriteWorkflowField,
  displaySampleStatus,
  sampleActionLabel,
  sampleTimelineAction,
  sampleLocationPatch,
  sampleEventSummary,
} from '../apps/web/src/admin/sample-format.ts';

test('workflow field editability follows the selected action and original value', () => {
  assert.equal(canWriteWorkflowField({ permission: 'editable', value: 'old' }, 'submit'), true);
  assert.equal(canWriteWorkflowField({ permission: 'editable', value: 'old' }, 'update'), true);
  assert.equal(canWriteWorkflowField({ permission: 'editable', value: 'old' }, 'reject'), false);
  assert.equal(canWriteWorkflowField({ permission: 'supplement_only', value: null }, 'supplement'), true);
  assert.equal(canWriteWorkflowField({ permission: 'supplement_only', value: 'filled' }, 'supplement'), false);
  assert.equal(canWriteWorkflowField({ permission: 'fill_once', value: '' }, 'submit'), true);
  assert.equal(canWriteWorkflowField({ permission: 'fill_once', value: 'filled' }, 'submit'), false);
  assert.equal(canWriteWorkflowField({ permission: 'readonly', value: 'x' }, 'update'), false);
  assert.equal(canWriteWorkflowField({ permission: 'editable', value: 'x' }, 'approve'), true);
});

test('sample edit sends location fields only when they actually change', () => {
  assert.deepEqual(sampleLocationPatch({ shelfId: undefined, status: 'stored' }, { status: 'stored' }), {});
  assert.deepEqual(
    sampleLocationPatch({ shelfId: 'A', status: 'stored' }, { shelfId: 'A', status: 'stored' }),
    {},
  );
  assert.deepEqual(
    sampleLocationPatch({ shelfId: 'A', status: 'stored' }, { shelfId: 'B', status: 'sealed' }),
    { shelfId: 'B', status: 'sealed' },
  );
});

test('selection stage does not replace the separate stock label', () => {
  assert.equal(displaySampleStatus({
    deliveryMode: 'onsite', status: 'END', selectionStage: 'END', inventoryStatus: 'stored',
  }), 'stored');
  assert.equal(sampleActionLabel('workflow.skip'), '本品跳过');
});

test('onsite display status agrees with filtering until stored or sealed', () => {
  assert.equal(displaySampleStatus({ deliveryMode: 'onsite', status: 'pending' }), 'onsite');
  assert.equal(displaySampleStatus({ deliveryMode: 'onsite', status: 'stored' }), 'stored');
  assert.equal(displaySampleStatus({ deliveryMode: 'onsite', status: 'sealed' }), 'sealed');
  assert.equal(displaySampleStatus({ deliveryMode: 'courier', status: 'pending' }), 'pending');
});

test('the timeline labels the decision in this submission and leaves a masked approval neutral', () => {
  const event = {id:'flow:1',at:'',actorName:'',action:'workflow.approve',nodeKey:'N8_CEO_APPROVE',detail:{},comment:'不按备注猜测'};
  assert.deepEqual(sampleTimelineAction(event), {label:'已审批',color:'blue'});
  assert.deepEqual(sampleTimelineAction({...event,orderDecision:'order'}), {label:'批准下单',color:'green'});
  assert.deepEqual(sampleTimelineAction({...event,orderDecision:'decline'}), {label:'不批准下单',color:'red'});
  assert.deepEqual(sampleTimelineAction({...event,detail:[{field_key:'order_decision',new_value:'decline'}]}),
    {label:'不批准下单',color:'red'});
  assert.deepEqual(sampleTimelineAction({...event,action:'workflow.reject',orderDecision:'decline'}), {label:'退回',color:'red'});
  assert.deepEqual(sampleTimelineAction({...event,nodeKey:'N3_SAMPLE_AUDIT'}), {label:'通过审批',color:'green'});
});

test('timeline summaries use submission field names and avoid internal attachment and reference identifiers', () => {
  const event = {id:'flow:2',at:'',actorName:'',action:'workflow.submit',detail:[
    {field_key:'field_123456',label:'复核结论',type:'select',old_value:'no',new_value:'yes'},
    {field_key:'price',label:'调整单价',type:'decimal',old_value:0,new_value:7.25},
    {field_key:'report',label:'质检报告',type:'file',new_value:'cloud://private/report.pdf'},
  ]};
  assert.equal(sampleEventSummary(event),'复核结论：否 → 是；调整单价：0 → 7.25；质检报告：空 → 已上传');
  assert.equal(sampleEventSummary({...event,detail:[{field_key:'field_987',type:'reference',new_value:'u-111'}]}),'表单内容：空 → 已记录');
  assert.equal(sampleEventSummary({...event,action:'workflow.reviewStage',detail:{instanceId:'i-1'}}),'');
});

test('timeline labels and summaries expose concise changes without requiring presentation markup', () => {
  assert.equal(sampleActionLabel('inbound.confirm'), '确认入库');
  assert.equal(sampleActionLabel('workflow.reject'), '退回');
  assert.equal(sampleEventSummary({ detail: { fields: ['name', 'quantity'] } } as never), '更新字段：name、quantity');
  assert.equal(
    sampleEventSummary({ detail: [{ field_key: 'quantity', old_value: 1, new_value: 2 }] } as never),
    'quantity：1 → 2',
  );
  assert.equal(sampleEventSummary({ comment: '资料已复核', detail: {} } as never), '资料已复核');
});

test('详情按档案模式区分入库、补货位和短收，切换样品清空质检草稿', async () => {
  const { createRequire } = await import('node:module');
  const web = createRequire(new URL('../apps/web/package.json', import.meta.url));
  const { ref } = web('vue');
  const { permissionCode } = web('@senche/constants');
  const { session } = await import('../apps/web/src/admin/session.ts');
  const { useDetailInventory } = await import('../apps/web/src/admin/pages/sample-detail-inventory.ts');
  const previous = session.state.profile;
  session.state.profile = {
    userId: 'u', roleIds: [], menus: [], clientScope: 'web',
    permissions: [permissionCode.inboundReceive, permissionCode.inboundConfirm, permissionCode.sampleLocationUpdate],
  };
  try {
    const workspace = ref({ blind: false, batches: [{ id: 'b', state: 'pending' }, { id: 'c', state: 'confirmed' }] });
    const record = ref({ enabled: true });
    const stock = useDetailInventory({
      workspace, sample: ref({ remainingQuantity: 4, currentStockQuantity: 2, stockByShelf: [], reviewStatus: 'draft' }),
      sampleId: ref('a'), revision: ref(1), view: ref('basic'), busy: ref(''),
      initialLoad: async () => assert.fail(), operationFailed: async () => assert.fail(),
    }, record, ref(''));
    const actions = () => stock.stockActions.value.map(a => a.value);
    stock.syncInventory();
    assert.deepEqual(actions(), ['confirm', 'receive', 'move']);
    assert.equal(stock.confirm.receiptBatchId, 'b');
    assert.equal(stock.confirmBlocker.value, '');
    stock.startInspection('b');
    assert.equal(stock.inspection.value?.id, 'b');
    stock.inspectionFields.evidenceFiles.push('file');
    record.value = undefined;
    assert.deepEqual(actions(), ['confirm', 'receive', 'assign', 'close']);
    assert.equal(stock.confirmBlocker.value, '无法核对入库审核状态，请刷新');
    workspace.value.blind = true;
    assert.deepEqual(actions(), []);
    stock.resetInventory();
    assert.equal(stock.inspection.value, undefined);
    assert.deepEqual(stock.inspectionFields.evidenceFiles, []);
    assert.equal(stock.confirm.receiptBatchId, undefined);
  } finally {
    session.state.profile = previous;
  }
});
