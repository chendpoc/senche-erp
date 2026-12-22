import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { reviewedAttachment } from '../packages/database/src/flow-runtime/stage-overview.ts';
import { sharedMigration } from './helpers/shared-migration.ts';
import { withIsolatedPg } from './helpers/postgres.ts';
import { testWorkspaceId } from '../scripts/fixtures/workspace.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { transaction } from '../packages/database/src/database.ts';
import { executeFlowAction } from '../packages/database/src/flow-runtime.ts';
import { selectionRpc } from '../packages/database/src/selection-rpc.ts';
import { selectionPlan, selectionView } from '../packages/database/src/selection-plan.ts';

test(
  'selection RPC checks web access, stamps, idempotency and frozen state',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    await withIsolatedPg(async (db) => {
      await migrate(db);
      await db.query(await sharedMigration('130_native_stages'));
      const access = randomBytes(32).toString('hex');
      await db.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES ($1)', [testWorkspaceId]);
      await db.query(`UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('manager','system-bootstrap','warehouse_manager') ON CONFLICT DO NOTHING;
      INSERT INTO senche.wf_form_schema(id,name,state) VALUES ('contract','合同','active'), ('quote','报价','active');
      INSERT INTO senche.wf_form_version(id,schema_id,number,snapshot)
        SELECT id,id,1,'{"fields":[{"field_key":"field_file","type":"file","label":"凭证","storage_target":"extra:field_file"},
          {"field_key":"field_name","type":"short_text","label":"名称","validation":{"required":true},"storage_target":"extra:field_name"}]}'::jsonb
        FROM senche.wf_form_schema WHERE id IN ('contract','quote');
      INSERT INTO senche.wf_definition_version(id,definition_id,number,snapshot)
        SELECT 'test-flow',definition_id,number+1,jsonb_set(snapshot,'{nodes}',(
          SELECT jsonb_agg(CASE WHEN n->>'node_key'='N4_CONFIRM_MEETING' THEN n||'{"form_bindings":[
            {"title":"合同","scope":"sample","form_version_id":"contract","required":true,"role_id":"warehouse_manager"},
            {"title":"报价","scope":"sample","form_version_id":"quote","required":true,"role_id":"warehouse_manager"}]}'::jsonb ELSE n END)
          FROM jsonb_array_elements(snapshot->'nodes') n))
        FROM senche.wf_definition_version WHERE id=(SELECT active_version_id FROM senche.wf_definition WHERE id='standard-sample-v21');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,review_status) VALUES ('rpc','rpc','样品','N4_CONFIRM_MEETING','system-bootstrap','approved');
      INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
      VALUES ('i','rpc','test-flow','active','{"activeNodes":["N4_CONFIRM_MEETING"],"completedNodes":["N1_SUBMIT","N2_WAREHOUSE_IN","N3_SAMPLE_AUDIT","N4_PRE_PRICING"]}',true,'N4_CONFIRM_MEETING');
      INSERT INTO senche.wf_task(id,instance_id,node_id,assignee_role_id,status)
      VALUES ('confirm','i','N4_CONFIRM_MEETING','warehouse_manager','active');`);
      await db.query(
        `INSERT INTO senche.sys_user_access_token(id,user_id,client_scope,token_digest,expires_at)
      VALUES('manager','system-bootstrap','web',$1,now()+interval '10 minutes')`,
        [access],
      );
      const rpc = async (
        body: object | null = null,
        key: string | null = null,
        stamp: string | null = null,
        change: object | null = null,
        hash = access,
      ) =>
        (
          await db.query('SELECT public.senche_selection_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) result', [
            testWorkspaceId,
            hash,
            'web',
            null,
            'rpc',
            body,
            key,
            stamp,
            change,
          ])
        ).rows[0].result;
      await assert.rejects(rpc(null, null, null, null, randomBytes(32).toString('hex')), /SESSION_REVOKED/);
      const names = [
        'workspace',
        'access_hash',
        'client',
        'app_id',
        'sid',
        'body',
        'request_key',
        'stamp',
        'change',
      ];
      const request: typeof fetch = async (url, options) => {
        const review = String(url).endsWith('/rpc/senche_stage_view_v1');
        assert.ok(review || String(url).endsWith('/rpc/senche_selection_v1'));
        const args = JSON.parse(String(options?.body));
        try {
          const result = review ? await db.query(
            'SELECT public.senche_stage_view_v1($1,$2,$3,$4,$5,$6,$7) result',
            [args.workspace,args.access_hash,args.client,args.app_id,args.sid,args.stage_key,args.history_page],
          ) : await db.query(
            'SELECT public.senche_selection_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) result',
            names.map((name) => args[name]),
          );
          return Response.json(result.rows[0].result);
        } catch (error) {
          const cause = error as { code: string; message: string };
          if (cause.code !== 'P0001') throw error;
          return Response.json({ code: cause.code, message: cause.message }, { status: 400 });
        }
      };
      const run = (input?: object, key?: string) =>
        selectionRpc('fixture', testWorkspaceId, access, 'web', 'rpc', input, key, undefined, request);
      assert.equal((await run())?.nodeKey, 'N4_CONFIRM_MEETING');
      const review = (stageKey?: string,historyPage=1) => selectionRpc('fixture', testWorkspaceId, access, 'web',
        'rpc', undefined,undefined,undefined,request,undefined,undefined,{stageKey,historyPage});
      assert.equal((await run())?.overview, undefined);
      const summary = (await review())?.overview;
      assert.ok(summary);
      assert.deepEqual(summary.forms,{});
      assert.deepEqual(summary.infos.find(n=>n.id==='N4_CONFIRM_MEETING')?.missing,['合同未提交','报价未提交']);
      await assert.rejects(review('never-registered'), {code:'INVALID_ARGUMENT'});
      const initial = (await rpc()).snapshot;
      const first = selectionView(initial);
      assert.equal(first.activeTaskId,'confirm');
      assert.equal(first.boundForms.length, 2);
      // A second role must not undo a blind review via the sibling task payload.
      const masked = structuredClone(initial);
      masked.contexts.tasks[0].node_id='N1_SUBMIT';
      masked.contexts.instances[0].current_node_key='N1_SUBMIT';
      masked.contexts.samples[0].extra_data.product_images=['cloud://fixture/private-photo'];
      masked.contexts.samples[0].extra_data.remarks='未经授权的联系方式';
      masked.history=[{node_id:'N1_SUBMIT',field_diffs:[{field_key:'owner_id',new_value:'system-bootstrap'}],comment:'私人备注'}];
      masked.roleIds.push('quality_control');
      masked.review={blind:true,tasks:[],selected:null,submissions:[],files:{},refs:{},schemas:{}};
      const guarded = selectionView(masked);
      assert.equal(guarded.overview?.blind,true);
      assert.deepEqual(guarded.boundForms,[]);
      assert.doesNotMatch(JSON.stringify(guarded),/cloud:\/\/|system-bootstrap|私人备注|owner_id|未经授权的联系方式/);
      delete masked.review;
      assert.doesNotMatch(JSON.stringify(selectionView(masked)),/cloud:\/\/|system-bootstrap|私人备注|owner_id|未经授权的联系方式/);
      // Blind specialists retain the fields they must fill. A read-only BOM can contain
      // the buyer's name or links. Neither belongs in the task, preview or history.
      for (const format of ['text', 'file']) {
        const pricing = structuredClone(initial);
        const pricingKey = 'N6B_PRICING_BOM';
        pricing.contexts.tasks[0].node_id = pricingKey;
        const qi = pricing.contexts.instances[0];
        qi.current_node_key = pricingKey;
        qi.state.activeNodes = [pricingKey];
        qi.state.completedNodes.push('N6A_BUYER_DETAIL');
        qi.form_values = {
          $standard: {
            buyer_bom_format: format,
            buyer_bom_lines: '买手姓名测试',
            buyer_bom_file: 'cloud://fixture/buyer-photo.xlsx',
            buyer_bom_quote: 12,
            pricing_bom_file: 'cloud://fixture/pricing.xlsx',
          },
        };
        pricing.history = [
          {
            node_id: pricingKey,
            comment: '买手姓名测试',
            field_diffs: [
              { field_key: 'buyer_bom_lines', new_value: '买手姓名测试' },
              { field_key: 'buyer_bom_file', new_value: 'cloud://fixture/buyer-photo.xlsx' },
            ],
          },
        ];
        pricing.review = {
          blind: true,
          tasks: [],
          selected: null,
          submissions: [],
          files: {},
          refs: {},
          schemas: {},
        };
        const projected = selectionView(pricing);
        assert.ok(projected.overview?.blind);
        delete pricing.review;
        const input = {
          sampleId: 'rpc',
          nodeKey: pricingKey,
          expectedVersion: first.expectedVersion,
          actionType: 'update',
          payload: { pricing_bom_file: 'cloud://fixture/pricing.xlsx' },
        };
        for (const view of [
          projected,
          selectionView(pricing),
          selectionView(pricing, pricingKey, input),
        ]) {
          assert.equal(
            view.fields.find((f) => f.field_key === 'pricing_bom_file')?.value,
            'cloud://fixture/pricing.xlsx',
          );
          assert.equal(
            view.fields.find((f) => f.field_key === 'pricing_bom_file')?.permission,
            'editable',
          );
          assert.ok(!view.fields.some((f) => /_bom_(format|lines|quote)$/.test(f.field_key)));
          assert.doesNotMatch(
            JSON.stringify(view),
            /买手姓名测试|buyer-photo\.xlsx|buyer_bom_(?:lines|file)/,
          );
        }
      }
      const advance = {
        sampleId: 'rpc',
        nodeKey: first.nodeKey,
        expectedVersion: first.expectedVersion,
        actionType: 'submit',
        payload: {},
      };
      await assert.rejects(run(advance, 'before-forms'), { code: 'FIELD_REQUIRED' });
      await assert.rejects(
        transaction(db, (tx) => executeFlowAction(tx, initial.actor, advance)),
        { code: 'FIELD_REQUIRED' },
      );
      const send = {
        ...advance,
        formVersionId: 'contract',
        formRevision: 0,
        taskId: 'confirm',
        payload: { field_name: '合同A' },
      };
      const other = { ...initial, roleIds: ['internal_buyer'] };
      assert.deepEqual(selectionView(other).boundForms, []);
      assert.throws(() => selectionPlan(other, send), { code: 'FORBIDDEN' });
      const file = 'cloud://fixture/contract.pdf';
      const attached = { ...send, payload: { ...send.payload, field_file: [file] } };
      await assert.rejects(run(attached, 'denied-file'), { code: 'FORBIDDEN' });
      await db.query(
        `INSERT INTO senche.biz_material_upload(id,actor_id,object_key,mime,bytes,sample_id)
        VALUES('contract','system-bootstrap',$1,'application/pdf',50,'rpc')`,
        [file],
      );
      const directFile = 'cloud://fixture/workflow/quote.xlsx';
      await db.query(`INSERT INTO senche.wf_bound_attachment(file_id,task_id,form_version_id,field_key,actor_id,byte_size)
        VALUES ($1,'confirm','quote','field_file','system-bootstrap',180)`,[directFile]);
      const quote = { ...send, formVersionId: 'quote', payload: { field_name: '报价',field_file:[directFile] } };
      const opened = await rpc(quote, 'quote-1');
      const saved = await run(attached, 'contract-1');
      assert.equal(saved?.boundForms[0].formRevision, 1);
      await db.query(`INSERT INTO senche.sys_user(id,name,status) VALUES('reader','复核人','active'),('other','无表权限','active');
        INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES
          ('reader-role','reader','warehouse_manager'),('other-role','other','super_admin')`);
      const download = async (id: string) =>
        (
          await db.query(
            "SELECT senche.stage_material_v1($1,$2,'web','uploads.download',jsonb_build_object('object_key',$3::text),NULL,NULL) result",
            [testWorkspaceId, id, file],
          )
        ).rows[0].result;
      assert.equal((await download('reader')).mime, 'application/pdf');
      await assert.rejects(download('other'), /FORBIDDEN/);
      await assert.rejects(run(send, 'stale-contract'), { code: 'CONFLICT_VERSION_MISMATCH' });
      // A separate task-local form revision remains valid after another contributor submits.
      await rpc(quote, 'quote-1', opened.stamp, selectionPlan(opened.snapshot, quote));
      const { snapshot, stamp } = await rpc();
      const view = selectionView(snapshot);
      assert.equal(view.nodeKey, 'N4_CONFIRM_MEETING');
      const body = {
        sampleId: 'rpc',
        nodeKey: view.nodeKey,
        expectedVersion: view.expectedVersion,
        actionType: 'submit',
        payload: {},
      };
      const change = selectionPlan(snapshot, body);
      const key = 'confirm-meeting-01';
      await assert.rejects(rpc(body, key, '0'.repeat(64), change), /CONFLICT|VERSION/);
      assert.equal((await run(body, key))?.nodeKey, 'N5_PRODUCT_MEETING');
      assert.equal((await run(body, key))?.nodeKey, 'N5_PRODUCT_MEETING');
      const after = selectionView((await rpc()).snapshot);
      assert.equal(after.nodeKey, 'N5_PRODUCT_MEETING');
      assert.equal(after.history.length, 1);
      const edited = await run({ ...send, formRevision: 1, payload: { field_name: '合同B' } }, 'contract-2');
      assert.deepEqual(
        edited?.boundForms[0].history.map((r) => r.values.field_name),
        ['合同B', '合同A'],
      );
      assert.deepEqual(edited?.boundForms[0].history[0].values.field_file, [file]);
      assert.equal(
        (await db.query("SELECT extra_data ? 'field_name' leaked FROM senche.biz_sample WHERE id='rpc'"))
          .rows[0].leaked,
        false,
      );
      const reviewed = await review('N4_CONFIRM_MEETING');
      assert.deepEqual(reviewed?.history,[]);
      assert.equal(reviewed?.activeTaskId,undefined);
      assert.deepEqual(reviewed?.fields,[]);
      assert.deepEqual(reviewed?.boundForms,[]);
      const stage = reviewed?.overview?.infos.find(n=>n.id==='N4_CONFIRM_MEETING');
      assert.equal(stage?.status,'completed');
      assert.equal(stage?.actionable,false);
      assert.equal(stage.extraFormRefs.length,2);
      const contract = reviewed?.overview?.forms[stage.extraFormRefs[0]];
      assert.equal(contract?.title,'合同');
      assert.equal(contract.history.length,2);
      assert.equal(contract.history[1].fields.find(f=>f.label==='名称')?.value,'未填写 → 合同A');
      assert.equal(contract.fields.find(f=>f.label==='名称')?.value,'合同B');
      assert.equal(reviewedAttachment(reviewed,file).bytes,50);
      assert.equal(reviewedAttachment(reviewed,directFile).bytes,180);
      assert.equal(reviewedAttachment(reviewed,directFile).mime,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      assert.throws(()=>reviewedAttachment({overview:summary},directFile),{code:'FORBIDDEN'});
      assert.throws(()=>reviewedAttachment(reviewed,'cloud://fixture/foreign.pdf'),{code:'FORBIDDEN'});
      const later = await review('N5_PRODUCT_MEETING');
      assert.throws(()=>reviewedAttachment(later,file),{code:'FORBIDDEN'});
      assert.equal((await db.query("SELECT count(*)::int n FROM senche.sys_audit_log WHERE action='workflow.reviewStage' AND object_id='rpc'")).rows[0].n,2);
      // Verify deterministic pages even when timestamps coincide. No other task's records.
      await db.query(`INSERT INTO senche.wf_bound_submission(id,task_id,form_version_id,revision,action_type,actor_id,values_json,field_diffs)
        SELECT 'page-'||n,'confirm','quote',n,'submit','system-bootstrap',jsonb_build_object('field_name','报价'||n),'[]'
        FROM generate_series(2,24) n`);
      const page1 = (await review('N4_CONFIRM_MEETING'))?.overview;
      const page2 = (await review('N4_CONFIRM_MEETING',2))?.overview;
      assert.ok(page1 && page2);
      const entries = (page: typeof page1)=>Object.values(page.forms).flatMap(f=>f.history.map(h=>h.id));
      assert.equal(entries(page1).length,20);
      assert.equal(page1.hasMoreHistory,true);
      assert.equal(page2.historyPage,2);
      assert.equal(page2.hasMoreHistory,false);
      assert.ok(entries(page2).length>0);
      assert.equal(new Set([...entries(page1),...entries(page2)]).size,20+entries(page2).length);
      assert.ok(entries(page1).includes('page-24'));
      await assert.rejects(review('N4_CONFIRM_MEETING',0),{code:'INVALID_ARGUMENT'});
      assert.equal(after.expectedVersion, view.expectedVersion + 1);
      assert.equal(
        (
          await db.query(
            "SELECT count(*)::int n FROM senche.preparation_event WHERE sample_id='rpc' AND status='ready'",
          )
        ).rows[0].n,
        1,
      );
      await assert.rejects(rpc(body, 'confirm-meeting-02', stamp, change), /CONFLICT|VERSION/);
      const updated = await run(
        {
          ...body,
          nodeKey: 'N5_PRODUCT_MEETING',
          actionType: 'update',
          expectedVersion: edited?.expectedVersion,
          payload: { meeting_feedback: '样品有待优化' },
        },
        'meeting-1',
      );
      assert.equal(updated?.fields.find((f) => f.field_key === 'meeting_feedback')?.value, '样品有待优化');
      assert.equal(
        (
          await db.query(
            "SELECT extra_data ? 'meeting_feedback' leaked FROM senche.biz_sample WHERE id='rpc'",
          )
        ).rows[0].leaked,
        false,
      );
      const returned = await run({ sampleId: 'rpc', nodeKey: 'N5_PRODUCT_MEETING', expectedVersion: updated!.expectedVersion, actionType: 'reject', payload: {}, comment: '补充检测报告' }, 'meeting-return');
      assert.equal(returned?.nodeKey, 'N4_CONFIRM_MEETING');
      await db.query("UPDATE senche.sys_user_access_token SET revoked_at=now() WHERE id='manager'");
      await assert.rejects(rpc(), /UNAUTHORIZED|FORBIDDEN|SESSION_REVOKED/);
    });
  },
);
