import assert from 'node:assert/strict';
import test from 'node:test';
import { basicExcelSpec, prepareBasicExcelPreview } from '../packages/database/src/basic-excel-import.ts';
import { buildWorkbook, inspectWorkbook } from '../packages/database/src/excel-workbook.ts';

test('native import previews raw signed workbook bytes for the same ERP account', async () => {
  const workspace = 'warehouse';
  const actor = 'buyer';
  const secret = 'fixture-only-workbook-signing-key';
  const context = {
    rows: [{
      sampleId: 'sample-1', sampleCode: 'X001', expectedVersion: 1,
      values: { sample_code: 'X001', name: '旧名称' },
      visibleKeys: ['sample_code', 'name'], editableKeys: ['name'],
    }],
    choices: { supplier_id: [], category_id: [] },
  };
  const original = await buildWorkbook(basicExcelSpec(workspace, actor, context), context.rows, secret);
  const { sheet } = await inspectWorkbook(original, secret);
  sheet.getCell('B2').value = '新名称';
  const bytes = Buffer.from(await sheet.workbook.xlsx.writeBuffer());
  const loadContext = async (sampleIds: string[]) => {
    assert.deepEqual(sampleIds, ['sample-1']);
    return context;
  };

  const web = await prepareBasicExcelPreview(bytes, workspace, actor, secret, loadContext);
  const mini = await prepareBasicExcelPreview(bytes, workspace, actor, secret, loadContext, ['miniprogram']);
  assert.equal(mini.fileHash, web.fileHash);
  assert.notEqual(mini.jobId, web.jobId);
  assert.deepEqual(mini.rows[0].field_diffs, [{ field: 'name', before: '旧名称', after: '新名称' }]);
  assert.equal(mini.rows[0].status, 'valid');
  assert.ok(mini.receipt.length > 0);
  await assert.rejects(prepareBasicExcelPreview(bytes, workspace, 'other-buyer', secret, loadContext, ['miniprogram']), {
    code: 'TEMPLATE_MISMATCH',
  });
});
