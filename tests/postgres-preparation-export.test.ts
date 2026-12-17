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
    const config = async (action:string, body:Record<string,unknown>) =>
      (await db.query('SELECT senche.stage_material_v1($1,$2,$3,$4,$5,$6,$7) AS data',
        ['65bfcd63b4754c74',admin,'web','excel.form.'+action,body,
          action==='detail'?null:'config-'+(++seq),action==='detail'?null:'b'.repeat(64)])).rows[0].data;
    const id='preparation-bom';
    const initial=await config('detail',{id});
    const draft={fields:[['test_dimensions','规格尺寸'],['test_material','材质']].map(([key,label])=>({
      field_key:key,excel_column_key:key,label,type:'short_text',storage_target:'extra:'+key
    }))};
    await config('save',{id,name:initial.name,draft,expectedVersion:initial.version});
    await config('publish',{id,draft,expectedVersion:(await config('detail',{id})).version});
    type Definition={kind:string;formVersionId:string;fields:{field_key:string;label:string}[]};
    const definitions:Definition[]=(await call({})).definitions;
    const bom=definitions.find(d=>d.kind==='bom')!;
    const risk=definitions.find(d=>d.kind==='risk')!;
    const dimensions=bom.fields.find(f=>f.label==='规格尺寸')!.field_key;
    const material=bom.fields.find(f=>f.label==='材质')!.field_key;
    assert.notEqual(dimensions,material);

    const source=new Workbook();
    const layout=source.addWorksheet('合成非食品 BOM');
    layout.getCell('B5').numFmt='@';
    layout.getCell('G9').value={formula:'LEN(B5)+LEN(F7)'};
    source.addWorksheet('资质');
    const maps=[
      {nodeKey:'preparation',formVersionId:bom.formVersionId,sheetName:layout.name,
        cells:[{address:'B5',fieldKey:dimensions},{address:'F7',fieldKey:material}]},
      {nodeKey:'preparation',formVersionId:risk.formVersionId,sheetName:'资质',
        cells:[{address:'C4',fieldKey:'risk_reason'}]}
    ];
    const bytes=Buffer.from(await source.xlsx.writeBuffer());
    const exportFor=async(actor:string,selected=maps)=>openOriginal(await fillOriginal(bytes,selected,
      preparationExportForms((await call({},actor)).forms)));
    await call({action:'submit',kind:'risk',revision:0,formVersionId:risk.formVersionId,values:{risk_reason:'合成受限说明'}});
    for(const [index,[size,texture]] of [['20 × 30 mm','合成木材'],['40 × 65 mm','合成金属']].entries()){
      await call({action:'submit',kind:'bom',revision:index,formVersionId:bom.formVersionId,
        values:{[dimensions]:size,[material]:texture}},'buyer');
      for(const selected of [maps.slice(0,1),maps]){
        const book=await exportFor(admin,selected);
        assert.deepEqual(book.worksheets.map(s=>s.name),selected.map(m=>m.sheetName));
        const sheet=book.getWorksheet(layout.name)!;
        assert.equal(sheet.getCell('B5').value,size);
        assert.equal(sheet.getCell('F7').value,texture);
        assert.equal(sheet.getCell('B5').numFmt,'@');
        assert.equal(sheet.getCell('G9').formula,'LEN(B5)+LEN(F7)');
      }
    }
    assert.deepEqual((await exportFor('buyer')).worksheets.map(s=>s.name),[layout.name]);
    await assert.rejects(exportFor('buyer',maps.slice(1)),/没有可导出/);
    await db.query("INSERT INTO senche.preparation_form(sample_id,kind,revision,content,actor_id) VALUES('s','design',1,'历史文本','buyer')");
    const legacy=preparationExportForms((await call({})).forms).find(f=>f.formVersionId==='design/1');
    assert.equal(legacy?.fields.find(f=>f.field_key==='content')?.value,'历史文本');
  });
});
