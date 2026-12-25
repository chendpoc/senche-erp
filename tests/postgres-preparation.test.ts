import test from 'node:test';
import assert from 'node:assert/strict';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';

test('selection preparation gates the newest revision, isolates risk and preserves stock', {skip:!process.env.PG_TEST_URL}, async () => {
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
    const projected = async (user=admin) => (await db.query(
      "SELECT senche.stage_sample_projection(s,$1)->>'preparationStatus' AS status FROM senche.biz_sample s WHERE s.id='s'", [user])).rows[0].status;
    await db.query("UPDATE senche.biz_sample SET review_status='pending' WHERE id='s'");
    assert.equal(await projected(),null);
    await db.query("UPDATE senche.biz_sample SET review_status='approved' WHERE id='s'");
    assert.equal(await projected(),'unselected');
    assert.equal((await call({})).status,'unselected');
    await call({action:'select'});
    assert.equal(await projected(),'preparing');
    assert.equal(await projected('buyer'),null);
    await call({action:'reselect'});
    assert.equal(await projected(),'reselect');
    await call({action:'select'});
    const definitions = (await call({})).definitions;
    assert.deepEqual(definitions.map((f:{kind:string})=>f.kind),['bom','design','risk']);
    await assert.rejects(call({action:'submit',kind:'design',revision:0,formVersionId:'old',values:{}}),/CONFLICT_VERSION_MISMATCH/);
    await assert.rejects(call({action:'submit',kind:'design',revision:0,formVersionId:'preparation-design/1',values:{unknown:'x'}}),/INVALID_ARGUMENT/);
    for (const kind of ['bom','design','risk']) {
      await call({action:'submit',revision:0,kind,formVersionId:'preparation-'+kind+'/1',values:kind==='design'?{design_spec:'初版'}:{}},kind==='risk'?admin:'buyer');
      if(kind!=='risk') await call({action:'review',revision:1,kind,result:'passed'});
    }
    await assert.rejects(call({action:'ready'}),/INVALID_ARGUMENT/);
    assert.equal((await call({},'buyer')).forms.some((f:{kind:string})=>f.kind==='risk'),false);
    await assert.rejects(call({action:'review',kind:'risk',revision:1,result:'passed'}),/INVALID_ARGUMENT/);
    await call({action:'submit',kind:'risk',revision:1,formVersionId:'preparation-risk/1',values:{supplier_risk_free:'no',risk_reason:'有风险'}});
    await assert.rejects(call({action:'review',kind:'risk',revision:2,result:'passed'}),/INVALID_ARGUMENT/);
    await call({action:'review',kind:'risk',revision:2,result:'rejected'});
    await call({action:'submit',kind:'risk',revision:2,formVersionId:'preparation-risk/1',values:{supplier_risk_free:'yes'}});
    await call({action:'review',kind:'risk',revision:3,result:'passed'});
    for(const action of ['ready','eliminate','reselect']) await assert.rejects(call({action},'buyer'),/FORBIDDEN/);
    await db.query(`INSERT INTO senche.wf_form_version(id,schema_id,number,snapshot)
      SELECT 'preparation-design/2',schema_id,2,jsonb_set(snapshot,'{fields,0,label}','"调整后的材质标题"')
      FROM senche.wf_form_version WHERE id='preparation-design/1';
      UPDATE senche.wf_form_schema SET active_version_id='preparation-design/2' WHERE id='preparation-design'`);
    await assert.rejects(call({action:'submit',kind:'design',revision:1,formVersionId:'preparation-design/1',values:{}}),/CONFLICT_VERSION_MISMATCH/);
    await call({action:'submit',kind:'design',revision:1,formVersionId:'preparation-design/2',values:{design_spec:'新版'}},'buyer');
    await assert.rejects(call({action:'ready'}),/INVALID_ARGUMENT/);
    assert.equal((await call({})).canReady,false);
    const history=(await call({})).forms;
    const designs = history.filter((f:{kind:string})=>f.kind==='design');
    assert.deepEqual(designs.map((f:{formVersionId:string})=>f.formVersionId),['preparation-design/2','preparation-design/1']);
    assert.equal(designs[0].fields[0].label,'调整后的材质标题');
    assert.notEqual(designs[1].fields[0].label,designs[0].fields[0].label);
    assert.deepEqual(history.filter((f:{kind:string})=>f.kind==='design').map((f:{values:{design_spec:string}})=>f.values.design_spec),['新版','初版']);
    assert.deepEqual(history.filter((f:{kind:string})=>f.kind==='design').map((f:{result:string})=>f.result),['pending','passed']);
    await call({action:'review',kind:'design',revision:2,result:'passed'});
    await call({action:'reselect'});
    assert.equal((await call({})).status,'reselect');
    await call({action:'select'});
    assert.equal((await call({})).canReady,true);
    assert.equal((await call({},'buyer')).canReady,false);
    await call({action:'ready'});
    assert.equal((await call({})).status,'ready');
    assert.equal(await projected(),'ready');
    await db.query(`INSERT INTO senche.biz_sample(id,code,name,status,owner_id,review_status) VALUES('s2','S2','乙','stored','buyer','approved');
      INSERT INTO senche.biz_receipt_batch(id,sample_id,quantity,state,received_by,confirmed_by,confirmed_at)
        VALUES('b2','s2',1,'confirmed','system-bootstrap','system-bootstrap',now());
      INSERT INTO senche.biz_sample_unit(id,sample_id,status,receipt_batch_id) VALUES ('u2','s2','stored','b2')`);
    await call({action:'select',sampleId:'s2'});
    await call({action:'eliminate',sampleId:'s2'});
    assert.equal((await call({sampleId:'s2'})).status,'eliminated');
    await assert.rejects(call({action:'select',sampleId:'s2'}),/FORBIDDEN/);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM senche.biz_sample_unit WHERE sample_id='s2' AND status='stored'")).rows[0].n,1);
    assert.deepEqual((await db.query("SELECT review_status,(SELECT count(*)::int FROM senche.biz_sample_unit WHERE sample_id='s') AS stock FROM senche.biz_sample WHERE id='s'")).rows,[{review_status:'approved',stock:1}]);
  });
});
