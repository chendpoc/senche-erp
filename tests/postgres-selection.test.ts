import { receiptQr } from '../packages/constants/src/sample-status.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { withIsolatedPg, createTestActor } from './helpers/postgres.ts';
import { selectionPlan, selectionView } from '../packages/database/src/selection-plan.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { transaction } from '../packages/database/src/database.ts';
import { validateFlowTopology } from '../packages/database/src/flow-definition.ts';
import { warehouseAction } from '../packages/constants/src/actions.ts';
import { dispatchFlowRuntime, executeFlowAction, startFlowInstance } from '../packages/database/src/flow-runtime.ts';
import { selectionDefinitionId, specialistKeys } from '../packages/database/src/flow-preset.ts';

test(
  'V2.1 approvals isolate inbound, resume kept samples, gate specialist return and freeze approval',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    await withIsolatedPg(async (db) => {
      await migrate(db);
      const actor = createTestActor();
      const query = (sql: string, args: unknown[] = []) => transaction(db, (tx) => tx.query(sql, args));
      const scan = async (mode: string, code = 'V21') => (await query(
        "SELECT stage_qrcode_v1('system-bootstrap',jsonb_build_object('code',$2::text,'mode',$1::text)) AS data", [mode, code]
      )).rows[0].data;
      const timelineSql = `SELECT stage_sample_workspace_v1('system-bootstrap','{"workspace":true,"id":"sample"}')->'timeline' AS events`;
      const readSample = async () => (await query(
        "SELECT stage_sample_workspace_v1('system-bootstrap','{\"workspace\":true,\"id\":\"sample\"}')->'sample' AS data"
      )).rows[0].data;
      const graph = (await query('SELECT draft FROM wf_definition WHERE id=$1', [selectionDefinitionId]))
        .rows[0].draft;
      const activeFormId = (
        await query("SELECT active_version_id id FROM wf_form_schema WHERE id='standard-sample-form'")
      ).rows[0].id;
      const schema = (await query('SELECT snapshot FROM wf_form_version WHERE id=$1', [activeFormId]))
        .rows[0].snapshot;
      const legacySchema = (
        await query("SELECT snapshot FROM wf_form_version WHERE id='standard-sample-form/1'")
      ).rows[0].snapshot;
      validateFlowTopology(graph, new Map([[activeFormId, schema]]));
      await query("UPDATE sys_user SET status='active' WHERE id='system-bootstrap'");
      await query(
        "INSERT INTO sys_user_role(id,user_id,role_id) VALUES ('m','system-bootstrap','warehouse_manager') ON CONFLICT DO NOTHING",
      );
      await query("INSERT INTO biz_category(id,name,code_prefix) VALUES ('cat','杯壶','CUP')");
      await query(`INSERT INTO biz_sample(id,code,owner_id,status,name,category_id,delivery_mode,extra_data,review_status)
      VALUES ('sample','V21','system-bootstrap','pending','样品','cat','courier','{"sample_quantity":2,"submitterId":"system-bootstrap"}','pending')`);
      // Reproduce a sample admitted before the meeting-return release.
      const publishedVersion = (await query('SELECT active_version_id FROM wf_definition WHERE id=$1', [selectionDefinitionId])).rows[0].active_version_id;
      await query("UPDATE wf_definition SET active_version_id='standard-sample-v21/1' WHERE id=$1", [selectionDefinitionId]);
      await transaction(db, (tx) =>
        startFlowInstance(tx, actor, { sampleId: 'sample', definitionId: selectionDefinitionId }, true),
      );
      await query('UPDATE wf_definition SET active_version_id=$1 WHERE id=$2', [publishedVersion, selectionDefinitionId]);
      const current = async () =>
        (await query("SELECT id,current_node_key,state FROM wf_instance WHERE sample_id='sample'")).rows[0];
      const id = (await current()).id;
      const readStages = async (stageKey?: string) => {
        const result = await transaction(db, tx=>dispatchFlowRuntime(tx,actor,warehouseAction.workflowCurrentNode,
          {sampleId:'sample',overview:true,stageKey}));
        assert.ok(result && 'overview' in result && result.overview);
        return result.overview;
      };
      await assert.rejects(readStages('not-a-stage'), { code:'INVALID_ARGUMENT', status:400 });
      const send = async (
        nodeKey: string,
        actionType: string,
        payload: Record<string, unknown> = {},
        rest: Record<string, unknown> = {},
      ) => {
        const expectedVersion = (await query("SELECT version FROM biz_sample WHERE id='sample'")).rows[0]
          .version;
        return transaction(db, (tx) =>
          executeFlowAction(tx, actor, {
            sampleId: 'sample',
            expectedVersion,
            nodeKey,
            actionType,
            payload,
            ...rest,
          }),
        );
      };
      assert.equal((await current()).current_node_key, 'N2_WAREHOUSE_IN');
      await assert.rejects(send('N2_WAREHOUSE_IN', 'submit'));
      const inbound = async (op: string, input: Record<string, unknown>) =>
        (await query("SELECT stage_inbound_v1('system-bootstrap',$1,$2) AS result", [op, input])).rows[0]
          .result;
      const progress = async () => (await query(
        "SELECT stage_sample_projection(s,'system-bootstrap')->'intake' progress FROM biz_sample s WHERE id='sample'",
      )).rows[0].progress;
      await query("INSERT INTO sys_user(id,name,status) VALUES ('i-buyer','买手','active')");
      await query("INSERT INTO sys_user_role(id,user_id,role_id) VALUES ('ib','i-buyer','internal_buyer')");
      const checkProgress = async (label: string) => {
        assert.equal((await progress()).label, label);
        const { sample } = (await query(
          "SELECT stage_sample_projection(s,'i-buyer') sample FROM biz_sample s WHERE id='sample'",
        )).rows[0];
        assert.equal(sample.selectionLabel, label);
        assert.equal(sample.intake.label, label);
        assert.deepEqual(sample.intake.batches, []);
        assert.equal(sample.intake.receive, false);
        assert.equal(sample.intake.confirm, false);
        assert.equal(sample.intake.inspectionForm, null);
      };
      await checkProgress('待收样');
      await query(`UPDATE biz_category SET inbound_forms='["spec"]' WHERE id='cat'`);
      assert.deepEqual((await progress()).missing, []);
      await query(`UPDATE biz_category SET inbound_forms='["credentials"]' WHERE id='cat'`);
      assert.deepEqual((await progress()).missing, ['资质附件']);
      await query(`UPDATE biz_category SET inbound_forms='[]' WHERE id='cat'`);
      const receipt = await inbound('inbound.receipts', {
        sampleId: 'sample',
        quantity: 1,
        state: 'pending',
      });
      await checkProgress('待入库审核');
      const label = receiptQr(receipt.id);
      assert.equal((await scan('normal', label)).available, false);
      const batch = { receiptBatchId: receipt.id, version: receipt.version };
      const confirmed = batch;
      await inbound('inbound.confirm', confirmed);
      await assert.rejects(inbound('inbound.confirm', confirmed));
      assert.equal(await progress(), null);
      assert.equal((await current()).current_node_key, 'N3_SAMPLE_AUDIT');
      const stock = async () =>
        (
          await query(
            "SELECT stage_inventory_projection(s,'system-bootstrap')->>'currentStockQuantity' quantity FROM biz_sample s WHERE id='sample'",
          )
        ).rows[0].quantity;
      assert.equal(await stock(), '1');
      const stored = await query(
        `SELECT stage_sample_list_v1('system-bootstrap','samples.list','{"status":"stored"}')->'rows' AS items`
      );
      assert.equal(stored.rows[0].items[0].selectionStage, 'N3_SAMPLE_AUDIT');
      await assert.rejects(() => send('N3_SAMPLE_AUDIT', 'approve', {
        supplier_risk_free: 'no', credentials_complete: 'yes', risk_reason: '风险未解除',
      }), /存在风险/);
      await assert.rejects(() => send('N3_SAMPLE_AUDIT', 'approve', {
        supplier_risk_free: 'yes', credentials_complete: 'no', credentials_missing_reason: '缺少资质',
      }), /资质不齐全/);
      assert.equal((await current()).current_node_key, 'N3_SAMPLE_AUDIT');
      await send('N3_SAMPLE_AUDIT', 'approve', { supplier_risk_free: 'yes', credentials_complete: 'yes' });
      assert.equal((await scan('normal')).available, false);
      const bom='cloud://env/workflow/bom.xlsx';
      await query("INSERT INTO wf_field_attachment(file_id,sample_id,node_key,field_key,actor_id,byte_size) VALUES ($1,'sample','N4_PRE_PRICING','buyer_bom_file','system-bootstrap',99)",[bom]);
      await assert.rejects(send('N4_PRE_PRICING','approve',{buyer_bom_file:'cloud://env/foo.pdf'}));
      await send('N4_PRE_PRICING','approve',{buyer_bom_file:bom});
      assert.equal((await current()).current_node_key,'N4_CONFIRM_MEETING');
      await send('info_quality','update',{quality_result:'no',quality_notes:'已复核'});
      await send('info_factory','update',{qc_passed:'yes'});
      await assert.rejects(send('info_factory','approve',{qc_passed:'yes'}));
      await assert.rejects(send('info_factory','update',{product_decision:'selected'}));
      assert.equal((await current()).current_node_key,'N4_CONFIRM_MEETING');
      assert.equal((await readSample()).selectionLabel, '初筛通过');
      assert.equal((await scan('normal')).available, true);
      const scanned = await scan('normal', label);
      assert.equal(scanned.receiptBatchId, receipt.id);
      assert.equal(scanned.sample.id, 'sample');
      assert.equal(scanned.quantity, 1);
      const second = await inbound('inbound.receipts', { sampleId: 'sample', quantity: 1, state: 'pending' });
      assert.notEqual(receiptQr(second.id), label);
      assert.equal((await scan('normal', receiptQr(second.id))).receiptBatchId, second.id);
      assert.equal((await scan('normal', label)).receiptBatchId, receipt.id);
      await query("UPDATE biz_receipt_batch SET state='voided' WHERE id=$1", [second.id]);
      await assert.rejects(scan('normal', receiptQr(second.id)), /QR_NOT_FOUND/);
      await assert.rejects(scan('presentation', label), /FORBIDDEN/);
      await assert.rejects(scan('normal', receiptQr('missing')), /QR_NOT_FOUND/);
      await assert.rejects(scan('presentation'), /FORBIDDEN/);
      assert.equal((await readSample()).selectionMeetingReady, false);
      await assert.rejects(inbound('inbound.preparation.save', { sampleId: 'sample', action: 'ready' }), /FORBIDDEN/);
      const snapshot = {
        actor,
        roleIds: ['warehouse_manager'],
        permissions: ['sample:list:view', 'workflow:node:submit'],
        history: [],
        contexts: {
          instances: (
            await query('SELECT *,definition_version_id version_id FROM wf_instance WHERE id=$1', [id])
          ).rows,
          versions: (
            await query('SELECT *,snapshot graph FROM wf_definition_version WHERE definition_id=$1', [
              selectionDefinitionId,
            ])
          ).rows,
          forms: [
            { id: 'standard-sample-form/1', snapshot: legacySchema },
            { id: activeFormId, snapshot: schema },
          ],
          samples: (await query("SELECT * FROM biz_sample WHERE id='sample'")).rows,
          tasks: (await query("SELECT * FROM wf_task WHERE instance_id=$1 AND status='active'", [id])).rows,
          categoryPaths: [],
        },
      };
      const view = selectionView(snapshot);
      const confirm = {
        sampleId: 'sample',
        expectedVersion: view.expectedVersion,
        nodeKey: view.nodeKey,
        actionType: 'submit',
      };
      const plan = selectionPlan(snapshot, confirm);
      assert.equal(plan.preparation, 'ready');
      assert.equal(plan.tasks[0].node, 'N5_PRODUCT_MEETING');
      assert.equal(selectionView(snapshot).nodeKey, 'N4_CONFIRM_MEETING');
      assert.throws(() => selectionPlan({ ...snapshot, permissions: ['sample:list:view'] }, confirm));
      assert.throws(() => selectionPlan(snapshot, { ...confirm, expectedVersion: view.expectedVersion + 1 }));
      await send('N4_CONFIRM_MEETING', 'submit');
      assert.deepEqual(
        (await query("SELECT status FROM preparation_event WHERE sample_id='sample' ORDER BY id")).rows.map(
          (r) => r.status,
        ),
        ['preparing', 'ready'],
      );
      assert.equal((await readSample()).selectionMeetingReady, true);
      assert.equal((await readSample()).selectionLabel, '待上会');
      const listed = (await query("SELECT stage_sample_list_v1('system-bootstrap','samples.list','{}')->'rows' AS data")).rows[0].data;
      const meeting = listed.find(row => row.id === 'sample');
      assert.equal(meeting.selectionStage, 'N5_PRODUCT_MEETING');
      assert.equal(meeting.selectionMeetingReady, true);
      assert.equal((await scan('presentation')).available, true);
      const selectedBeforeReturn = await readSample();
      assert.equal(selectedBeforeReturn.meetingOutcome, null);
      await assert.rejects(send('N5_PRODUCT_MEETING', 'reject', {}, { comment: '未升级时打回失败' }));
      const beforeInstance = (await query('SELECT * FROM wf_instance WHERE id=$1', [id])).rows[0];
      const tasksBefore = (await query('SELECT * FROM wf_task WHERE instance_id=$1 ORDER BY id', [id])).rows;
      const historyBefore = (await query('SELECT f.* FROM wf_form_submission f JOIN wf_task t ON t.id=f.task_id WHERE t.instance_id=$1 ORDER BY f.id', [id])).rows;
      const sampleBefore = (await query("SELECT * FROM biz_sample WHERE id='sample'")).rows[0];
      await query(await readFile(new URL('../packages/database/src/sql/091_upgrade_meeting_return_instances.sql', import.meta.url), 'utf8'));
      const afterInstance = (await query('SELECT * FROM wf_instance WHERE id=$1', [id])).rows[0];
      assert.notEqual(afterInstance.definition_version_id, 'standard-sample-v21/1');
      const upgraded = (
        await query('SELECT definition_id,snapshot FROM wf_definition_version WHERE id=$1', [
          afterInstance.definition_version_id,
        ])
      ).rows[0];
      assert.equal(upgraded.definition_id, 'standard-sample-v21');
      const legacyExpected = (
        await query(
          "SELECT selection_meeting_return_graph(snapshot) g FROM wf_definition_version WHERE id='standard-sample-v21/1'",
        )
      ).rows[0].g;
      assert.deepEqual(upgraded.snapshot, legacyExpected);
      assert.equal(afterInstance.version, beforeInstance.version + 1);
      assert.deepEqual(afterInstance.state, beforeInstance.state);
      assert.equal(afterInstance.current_node_key, beforeInstance.current_node_key);
      const sampleAfter = (await query("SELECT * FROM biz_sample WHERE id='sample'")).rows[0];
      assert.equal(sampleAfter.version, sampleBefore.version + 1);
      assert.deepEqual(sampleAfter.extra_data, sampleBefore.extra_data);
      assert.equal(await stock(), '1');
      assert.deepEqual((await query('SELECT * FROM wf_task WHERE instance_id=$1 ORDER BY id', [id])).rows, tasksBefore);
      assert.deepEqual((await query('SELECT f.* FROM wf_form_submission f JOIN wf_task t ON t.id=f.task_id WHERE t.instance_id=$1 ORDER BY f.id', [id])).rows, historyBefore);
      assert.equal((await query("SELECT count(*)::int n FROM sys_audit_log WHERE object_id='sample' AND action='workflow.meetingReturnUpgrade'")).rows[0].n, 1);
      await send('N5_PRODUCT_MEETING', 'reject', {}, { comment: '补充产品资料后重新上会' });
      assert.equal((await current()).current_node_key, 'N4_CONFIRM_MEETING');
      const returned = await readSample();
      assert.equal(returned.selectionLabel, '初筛通过');
      assert.equal(returned.meetingOutcome, 'returned');
      await query("SELECT stage_sample_update_v1('system-bootstrap',$1)", [{ id: 'sample', version: returned.version, notes: '打回后补充的样品资料' }]);
      assert.equal((await readSample()).material.notes, '打回后补充的样品资料');
      assert.equal(returned.selectionMeetingReady, false);
      const returnedRows = (await query(`SELECT stage_sample_list_v1('system-bootstrap','samples.list','{"stageLabel":"meeting:returned","inventoryStatus":"stored"}')->'rows' AS data`)).rows[0].data;
      assert.deepEqual(returnedRows.map(row => row.id), ['sample']);
      await assert.rejects(scan('presentation'), /FORBIDDEN/);
      await send('N4_CONFIRM_MEETING', 'submit');
      assert.equal((await readSample()).selectionMeetingReady, true);
      assert.equal((await readSample()).meetingOutcome, null);
      await send('N5_PRODUCT_MEETING', 'submit', {
        product_decision: 'keep_sample',

      });
      assert.equal((await readSample()).selectionMeetingReady, false);
      await transaction(db, async (tx) => {
        await tx.query('SAVEPOINT before_elimination');
        const expectedVersion = (await tx.query("SELECT version FROM biz_sample WHERE id='sample'")).rows[0].version;
        await executeFlowAction(tx, actor, {
          sampleId: 'sample', expectedVersion, nodeKey: 'END_KEEP', actionType: 'submit',
          payload: { product_decision: 'eliminated' }, comment: '产品会淘汰',
        });
        const pool = (await tx.query(
          `SELECT stage_sample_list_v1('system-bootstrap','samples.pool','{}')->'rows' AS items`
        )).rows[0].items;
        assert.equal(pool[0].id, 'sample');
        assert.equal(pool[0].currentStockQuantity, 1);
        await tx.query('ROLLBACK TO SAVEPOINT before_elimination');
      });
      await send('END_KEEP', 'submit');
      assert.equal((await current()).current_node_key,'N5_PRODUCT_MEETING');
      await send('N5_PRODUCT_MEETING','update',{meeting_feedback:'复评意见'});
      assert.equal((await current()).current_node_key,'N5_PRODUCT_MEETING');
      await send('N5_PRODUCT_MEETING', 'submit', { product_decision: 'selected' });
      const blindStages = await readStages('N1_SUBMIT');
      assert.equal(blindStages.blind, true);
      const masked = (await query(timelineSql)).rows[0].events;
      assert.ok(masked.some(event=>event.id.startsWith('flow:')));
      assert.ok(masked.every(event=>event.orderDecision===undefined && !Array.isArray(event.detail)));
      assert.equal(blindStages.infos.filter(n=>n.status==='active').length, 5);
      assert.doesNotMatch(JSON.stringify(blindStages),/system-bootstrap|owner_id|buyer_phone|cloud:\/\//);

      assert.equal(blindStages.infos.find(n=>n.id==='END_ELIMINATED')?.status,'unselected');
      const scoped = await query(`SELECT stage_sample_blind('system-bootstrap','sample') AS here,
        stage_sample_blind('system-bootstrap','unrelated') AS elsewhere`);
      assert.deepEqual(scoped.rows[0], { here: true, elsewhere: false });
      assert.equal((await readSample()).ownerId, undefined);
      await assert.rejects(send(specialistKeys[0], 'submit', {}, { skip: true }));
      await send('N6C_QC_AUDIT', 'update', { qc_passed: 'no' });
      await assert.rejects(send('N6C_QC_AUDIT', 'submit', {}, { skip: true, comment: '不合格不得跳过' }));
      await send('N6C_QC_AUDIT', 'update', { qc_passed: 'yes' });
      await assert.rejects(send('N7_EXEC_OFFICE', 'submit', { order_quantity: 1, live_date: '2026-12-20' }));
      for (const key of specialistKeys)
        await send(key, 'submit', {}, { skip: true, comment: '本品无需填写' });
      const schedule = () => send('N7_EXEC_OFFICE', 'submit', { order_quantity: 5, live_date: '2026-12-20' });
      await schedule();
      await send('N8_CEO_APPROVE', 'reject', {}, { comment: '核对排期' });
      await send('N7_EXEC_OFFICE', 'reject', {}, { comment: '复查', returnNodeKeys: [specialistKeys[0]] });
      assert.deepEqual((await current()).state.activeNodes, [specialistKeys[0]]);
      const reviewedReturn = await readStages('N7_EXEC_OFFICE');
      assert.equal(reviewedReturn.blind,false);
      assert.equal(reviewedReturn.forms.main.history[0].note,'复查');
      assert.deepEqual(reviewedReturn.forms.main.history[0].targets,[reviewedReturn.infos.find(n=>n.id===specialistKeys[0])?.title]);
      assert.equal(reviewedReturn.infos.find(n=>n.id===specialistKeys[0])?.status,'needs_rework');
      assert.equal(reviewedReturn.infos.find(n=>n.id===specialistKeys[0])?.rounds,2);
      assert.equal(reviewedReturn.infos.filter(n=>n.status==='skipped').length,4);
      const reopened = await readStages(specialistKeys[0]);
      const incoming = reopened.forms.main.history.find(row=>row.note==='复查');
      assert.equal(incoming?.round,2);
      assert.match(incoming?.action ?? '',/总办.*退回/);
      assert.deepEqual(incoming?.fields,[]);
      assert.ok(!(await readStages(specialistKeys[1])).forms.main.history.some(row=>row.note==='复查'));
      assert.ok(reviewedReturn.infos.every(n=>!n.enable && n.actions.length===0));
      await send(specialistKeys[0], 'submit', {}, { skip: true, comment: '复查后确认无需填写' });
      await schedule();
      await assert.rejects(send('N8_CEO_APPROVE', 'approve', { order_decision: 'decline' }));
      const approve = () => send('N8_CEO_APPROVE', 'approve', { order_decision: 'order' });
      await query(
        "DELETE FROM sys_user_role WHERE user_id='system-bootstrap' AND role_id='warehouse_manager'",
      );
      await assert.rejects(approve(), { code: 'FORBIDDEN' });
      await query(
        "INSERT INTO sys_user_role(id,user_id,role_id) VALUES ('manager','system-bootstrap','warehouse_manager')",
      );
      await transaction(db, async (tx) => {
        await tx.query('SAVEPOINT before_decline');
        const expectedVersion = (await tx.query("SELECT version FROM biz_sample WHERE id='sample'")).rows[0].version;
        await executeFlowAction(tx, actor, {
          sampleId: 'sample', expectedVersion, nodeKey: 'N8_CEO_APPROVE', actionType: 'approve',
          payload: { order_decision: 'decline' }, comment: '预算不通过',
        });
        const result = await tx.query("SELECT current_node_key FROM wf_instance WHERE sample_id='sample'");
        assert.equal(result.rows[0].current_node_key, 'END_DECLINED');
        const events = (await tx.query(timelineSql)).rows[0].events;
        const declined = events.find(event=>event.nodeKey==='N8_CEO_APPROVE' && event.action==='workflow.approve');
        assert.equal(declined.orderDecision,'decline');
        const diff = declined.detail.find(d=>d.field_key==='order_decision');
        assert.equal(diff.new_value,'decline');
        assert.equal(diff.label,'是否下单');
        assert.equal(diff.type,'select');
        assert.ok(!JSON.stringify(declined).includes('boundSubmissions'));
        await tx.query('ROLLBACK TO SAVEPOINT before_decline');
      });
      const concurrent = await Promise.allSettled([approve(), approve()]);
      assert.equal(concurrent.filter(result => result.status === 'fulfilled').length, 1);
      await assert.rejects(approve());
      assert.equal((await current()).current_node_key, 'END');
      const closed=await readStages('N8_CEO_APPROVE');
      assert.equal(closed.infos.find(n=>n.id==='END')?.status,'completed');
      assert.equal(closed.infos.find(n=>n.id==='END_DECLINED')?.status,'unselected');
      assert.ok(closed.infos.every(n=>!n.actionable));
      assert.equal(closed.forms.main.history[0].round,2);
      assert.equal(closed.forms.main.history[0].action,'批准下单');
      const decisions = (await query(timelineSql)).rows[0].events.filter(event=>event.nodeKey==='N8_CEO_APPROVE');
      assert.equal(decisions.find(event=>event.action==='workflow.approve').orderDecision,'order');
      assert.ok(decisions.filter(event=>event.action==='workflow.reject').every(event=>event.orderDecision===undefined));
      assert.ok(closed.forms.main.history[0].fields.some(f=>f.value.includes('批准下单')));
      assert.doesNotMatch(JSON.stringify(closed),/boundSubmissions|snapshot|system-bootstrap/);
      assert.equal(await stock(), '1');
      assert.equal((await readSample()).selectionLabel, '已批准下单');
      const records = await query(
        "SELECT values_json FROM wf_form_submission WHERE values_json->>'order_decision'='order'",
      );
      assert.equal(records.rowCount, 1);
      assert.equal(records.rows[0].values_json.snapshot.order_quantity, 5);
      await query("INSERT INTO sys_user_role(id,user_id,role_id) VALUES ('ext','system-bootstrap','external_buyer')");
      await assert.rejects(readStages('N1_SUBMIT'), { code:'FORBIDDEN', status:403 });
      const history = (await query(timelineSql)).rows[0].events;
      assert.ok(history.length > 0);
      for (const event of history) {
        assert.deepEqual(event.detail, {});
        assert.equal(event.comment, undefined);
        assert.equal(event.actorId, undefined);
        assert.equal(event.orderDecision, undefined);
      }
    });
  },
);
