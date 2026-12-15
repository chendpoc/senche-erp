import { createRequire } from 'node:module';
import { preparationExportForms } from '../packages/database/src/preparation-export.ts';
import { fillOriginal, openOriginal } from '../packages/database/src/sample-template-workbook.ts';
const {Workbook} = createRequire(new URL('../packages/database/package.json', import.meta.url))('exceljs');
import test from 'node:test';
import assert from 'node:assert/strict';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';

test('export fills the newest visible preparation revision for each form', {skip:!process.env.PG_TEST_URL}, async () => {
  await withIsolatedPg(async db => {
    await migrate(db);
    const admin='system-bootstrap';
    await db.query(`UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('65bfcd63b4754c74');
      INSERT INTO senche.sys_user(id,name,status,dept_id) VALUES ('buyer','甲','active','root');
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('buyer-role','buyer','internal_buyer');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,review_status,extra_data)
        VALUES('s','S','测试','stored','buyer','approved','{"submitterId":"buyer"}');
      INSERT INTO senche.biz_receipt_batch(id,sample_id,quantity,state,received_by,confirmed_by,confirmed_at)
        VALUES('b','s',1,'confirmed','system-bootstrap','system-bootstrap',now());
      INSERT INTO senche.biz_sample_unit(id,sample_id,status,receipt_batch_id) VALUES ('u','s','stored','b')`);
    let seq=0;
    const call=async (args:Record<string,unknown>,actor=admin) => (await db.query(
      'SELECT senche.stage_material_v1($1,$2,$3,$4,$5,$6,$7) AS data',
      ['65bfcd63b4754c74',actor,'web','inbound.preparation.'+(args.action?'save':'list'),{sampleId:'s',...args},
       args.action?'prepare-'+(++seq):null,args.action?'a'.repeat(64):null])).rows[0].data;
    await call({action:'select'});
    const source = new Workbook();
    const maps = ['bom','design','risk'].map(kind => {
      source.addWorksheet(kind);
      return {sheetName:kind,nodeKey:'preparation',formVersionId:kind+'/1',cells:[{address:'B3',fieldKey:'content'},{address:'C3',fieldKey:'revision'}]};
    });
    const original=Buffer.from(await source.xlsx.writeBuffer());
    const exportFor=async(actor:string) => openOriginal(await fillOriginal(original,maps,preparationExportForms((await call({},actor)).forms)));
    for(const kind of ['bom','design','risk']) await call({action:'submit',revision:0,kind,content:'甲版 '+kind});
    assert.equal((await exportFor(admin)).getWorksheet('risk')!.getCell('B3').value,'甲版 risk');
    for(const kind of ['bom','design','risk']) await call({action:'submit',revision:1,kind,content:'乙版 '+kind});
    const after=await exportFor(admin);
    for(const sheet of after.worksheets) {
      assert.equal(sheet.getCell('B3').value,'乙版 '+sheet.name);
      assert.equal(sheet.getCell('C3').value,2);
    }
    assert.deepEqual((await exportFor('buyer')).worksheets.map(s=>s.name),['bom','design']);
  });
});
