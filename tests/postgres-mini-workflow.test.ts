import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import test from 'node:test';
import { productionTarget } from '../packages/constants/src/target.ts';
import { inspectWorkbook } from '../packages/database/src/excel-workbook.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { nativeIdentityDigest } from '../packages/database/src/native-auth.ts';
import { sharedMiniStage, supportsSharedMiniStage } from '../packages/database/src/shared-mini-stage.ts';
import { testWorkspaceId as workspace } from '../scripts/fixtures/workspace.ts';
import { withIsolatedPg } from './helpers/postgres.ts';
import { sharedMigration } from './helpers/shared-migration.ts';

test(
  'native tasks and Excel downloads use the current WeChat binding, scope and frozen workflow',
  {
    skip: !process.env.PG_TEST_URL,
  },
  async () => {
    await withIsolatedPg(async pool => {
      await migrate(pool);
      for (const role of ['anon', 'authenticated', 'service_role']) {
        if (!(await pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount)
          await pool.query('CREATE ROLE ' + role);
      }
      const dir = new URL('../packages/database/src/shared-sql/', import.meta.url);
      for (const file of (await readdir(dir)).filter(f => /^\d+_[a-z_]+\.sql$/.test(f)).sort())
        await pool.query(await sharedMigration(file));
      const appId = productionTarget.appId;
      let openId = 'fixture-native-task-buyer';
      let identity = nativeIdentityDigest(appId, openId);
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [
        workspace,
      ]);
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      await pool.query(
        `INSERT INTO senche.sys_user_identity(id,user_id,provider,appid,openid)
      VALUES ('flow-binding','system-bootstrap','wechat_openid_sha256',$1,$2)`,
        [appId, identity],
      );
      await pool.query(`
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,delivery_mode)
        SELECT 's'||n,'CODE-'||n,'样品 '||n,'pending','system-bootstrap','onsite' FROM generate_series(1,8) n;
      UPDATE senche.biz_sample SET archived_at=now() WHERE id='s5';
      INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
        SELECT 'i'||n,'s'||n,d.active_version_id,'active',
          jsonb_build_object('activeNodes',jsonb_build_array(k),'completedNodes','[]'::jsonb) ||
          CASE WHEN n=6 THEN '{"skippedNodes":["N6D_DESIGN"]}'::jsonb ELSE '{}'::jsonb END,true,k
        FROM senche.wf_definition d CROSS JOIN (VALUES (1,'N1_SUBMIT'),(2,'N3_SAMPLE_AUDIT'),(3,'N5_PRODUCT_MEETING'),
          (4,'N1_SUBMIT'),(5,'N1_SUBMIT'),(6,'N6D_DESIGN'),(7,'N8_CEO_APPROVE'),(8,'N2_WAREHOUSE_IN')) x(n,k)
        WHERE d.id='standard-sample-v21';
      INSERT INTO senche.wf_task(id,instance_id,node_id,assignee_user_id,assignee_role_id,status)
        SELECT 't'||sample_id,id,current_node_key,CASE WHEN sample_id='s2' THEN 'system-bootstrap' END,
          CASE WHEN sample_id='s4' THEN 'external_buyer' WHEN sample_id<>'s2' THEN 'super_admin' END,
          CASE sample_id WHEN 's3' THEN 'needs_rework' WHEN 's2' THEN 'ready' ELSE 'active' END
        FROM senche.wf_instance WHERE id IN ('i1','i2','i3','i4','i5','i6','i7','i8');
    `);
      const access = await pool.query(`
      SELECT role FROM unnest(ARRAY['anon','authenticated','service_role']) role WHERE has_function_privilege(
        role,'public.senche_native_workflow_v1(text,text,text,text,jsonb)','execute')`);
      assert.deepEqual(access.rows, [{ role: 'service_role' }]);
      const request: typeof fetch = async (url, init) => {
        const q = JSON.parse(String(init?.body));
        const selection = String(url).endsWith('/rpc/senche_selection_v1');
        const review = String(url).endsWith('/rpc/senche_stage_view_v1');
        assert.ok(review || selection || String(url).endsWith('/rpc/senche_native_workflow_v1'));
        assert.equal(selection || review ? q.access_hash : q.identity_hash, identity);
        try {
          const { rows } = review
            ? await pool.query('SELECT public.senche_stage_view_v1($1,$2,$3,$4,$5,$6,$7) AS result',[
                q.workspace,q.access_hash,q.client,q.app_id,q.sid,q.stage_key,q.history_page])
            : selection
            ? await pool.query('SELECT public.senche_selection_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result', [
                q.workspace,
                q.access_hash,
                q.client,
                q.app_id,
                q.sid,
                q.body,
                q.request_key,
                q.stamp,
                q.change,
              ])
            : await pool.query('SELECT public.senche_native_workflow_v1($1,$2,$3,$4,$5) AS result', [
                q.workspace,
                q.app_id,
                q.identity_hash,
                q.operation,
                q.input,
              ]);
          return Response.json(rows[0].result);
        } catch (error) {
          const { code, message } = error as { code: string; message: string };
          if (code !== 'P0001') console.error(code, message);
          return Response.json({ code, message }, { status: 400 });
        }
      };
      const files = new Map<string, Buffer>();
      let signed = 0;
      let afterUpload = async () => {};
      const storage = {
        bucket: 'senche-erp',
        physicalBucket: 'fixture',
        secret: 'test-only-signing-secret'.repeat(2),
        async download(id: string) {
          return files.get(id)!;
        },
        async upload(path: string, bytes: Buffer) {
          const id = 'cloud://fixture/' + path;
          files.set(id, bytes);
          await afterUpload();
          return id;
        },
        async url(id: string) {
          assert.ok(files.has(id));
          signed++;
          return 'https://fixture.invalid/template';
        },
      };
      const signedStageKeys: string[][] = [];
      const call = async (action: string, input: object, key?: string) => {
        assert.ok(supportsSharedMiniStage(productionTarget.envId, action));
        return sharedMiniStage(
          { action, args: key ? [input, key] : [input] },
          { client: 'miniprogram', appId, openId },
          workspace,
          'test-key',
          'test-phone-secret',
          request,
          storage,
          async keys => {
            signedStageKeys.push([...keys]);
            return new Map(keys.map(id => [id,'https://fixture.invalid/review-photo']));
          },
        );
      };
      const acl = await pool.query(`SELECT role FROM unnest(ARRAY['anon','authenticated','service_role']) role
        WHERE has_function_privilege(role,'public.senche_stage_view_v1(text,text,text,text,text,text,integer)','execute')`);
      assert.deepEqual(acl.rows,[{role:'service_role'}]);
      const stage = async (sampleId: string,stageKey?: string) => {
        const reply = await call('workflow.currentNode',{sampleId,overview:true,stageKey});
        assert.equal(reply.ok,true,JSON.stringify(reply));
        return (reply.data as {overview?: import('../packages/utils/src/workflow-stage.ts').StageOverview}).overview;
      };
      const summary = await stage('s4');
      assert.ok(summary);
      assert.deepEqual(summary.forms,{});
      const initialStage = summary.infos.find(n=>n.id==='N1_SUBMIT');
      assert.equal(initialStage?.actionable,false);
      assert.ok(initialStage.assignee);
      assert.ok(summary.infos.some(n=>n.id==='N8_CEO_APPROVE' && n.status==='pending'));
      assert.equal((await stage('s5'))?.archived,true);
      assert.equal((await stage('s3'))?.infos.find(n=>n.id==='N5_PRODUCT_MEETING')?.status,'needs_rework');
      assert.equal((await stage('s6'))?.infos.find(n=>n.id==='N6D_DESIGN')?.status,'skipped');
      assert.equal((await stage('s8'))?.infos.find(n=>n.id==='N2_WAREHOUSE_IN')?.actionable,false);
      const list = async (input: object, action = 'workflow.listTasks') => {
        const reply = await call(action, input);
        assert.equal(reply.ok, true, JSON.stringify(reply));
        return reply.data as {
          rows: {
            id: string;
            sampleId: string;
            nodeKey: string;
            expectedVersion: number;
            bucket: string;
            title: string;
            node_names?: Record<string, string>;
          }[];
          hasMore: boolean;
        };
      };
      const denied = async (action: string, input: object, code: string) => {
        const reply = await call(action, input);
        assert.equal(reply.ok, false);
        assert.equal(reply.code, code);
      };
      const photo = 'cloud://'+productionTarget.envId+'.fixture/product.png';
      await pool.query(`UPDATE senche.biz_sample SET extra_data=jsonb_build_object('product_images',jsonb_build_array($1::text))
        WHERE id='s4'`,[photo]);
      await pool.query(`INSERT INTO senche.biz_material_upload(id,actor_id,object_key,mime,bytes,sample_id)
        VALUES ('photo','system-bootstrap',$1,'image/png',28,'s4')`,[photo]);
      await pool.query(`INSERT INTO senche.wf_task(id,instance_id,node_id,status,assignee_role_id,created_at)
        SELECT 'co-assignee',instance_id,node_id,status,'internal_buyer',created_at FROM senche.wf_task WHERE id='ts4'`);
      const direct = 'cloud://'+productionTarget.envId+'.fixture/workflow/direct.png';
      const unrelated = direct+'-other.png';
      await pool.query(`INSERT INTO senche.wf_field_attachment(file_id,sample_id,node_key,field_key,actor_id,byte_size)
        VALUES ($1,'s4','N1_SUBMIT','product_images','system-bootstrap',74),
        ($2,'s4','N1_SUBMIT','factory_credentials','system-bootstrap',99)`,[direct,unrelated]);
      await pool.query(`UPDATE senche.biz_sample SET extra_data=jsonb_build_object('product_images',$1::jsonb)
        WHERE id='s4'`,[JSON.stringify([photo,direct,unrelated])]);
      const detail = await stage('s4','N1_SUBMIT');
      assert.equal(detail?.infos.find(n=>n.id==='N1_SUBMIT')?.rounds,1);
      const photos = detail?.forms.main.fields.find(f=>f.id==='product_images')?.files;
      assert.deepEqual(photos?.map(f=>f.id),[photo,direct]);
      assert.equal(photos?.[1].mime,'image/png');
      assert.equal(detail?.forms.main.fields.find(f=>f.id==='category_family')?.value,'非食品');
      const download = { sampleId:'s4', overview:true, stageKey:'N1_SUBMIT', attachmentKey:photo };
      const fetched = await call('workflow.currentNode',download);
      assert.ok(fetched.ok,JSON.stringify(fetched));
      assert.equal((fetched.data as {url:string}).url,'https://fixture.invalid/review-photo');
      const second = await call('workflow.currentNode',{...download,attachmentKey:direct});
      assert.ok(second.ok,JSON.stringify(second));
      await denied('workflow.currentNode',{...download,attachmentKey:unrelated},'FORBIDDEN');
      await denied('workflow.currentNode',{...download,stageKey:'N2_WAREHOUSE_IN'},'FORBIDDEN');
      await denied('workflow.currentNode',{...download,sampleId:'s1'},'FORBIDDEN');
      await denied('workflow.currentNode',{...download,attachmentKey:photo+'.absent'},'FORBIDDEN');
      assert.deepEqual(signedStageKeys,[[photo],[direct]]);
      const first = await list({ pageSize: 2 });
      assert.equal(first.hasMore, true);
      assert.deepEqual(
        first.rows.map(r => [r.id, r.bucket]),
        [
          ['ts1', 'submit'],
          ['ts2', 'approve'],
        ],
      );
      assert.equal(first.rows[1].title, '样品管理（资质审核）');
      const last = await list({ page: 2, pageSize: 2 });
      assert.equal(last.hasMore, false);
      assert.deepEqual(
        last.rows.map(r => [r.id, r.bucket]),
        [['ts3', 'rework']],
      );
      for (const [bucket, id] of [
        ['submit', 'ts1'],
        ['supplement', 'ts1'],
        ['approve', 'ts2'],
        ['rework', 'ts3'],
      ])
        assert.deepEqual(
          (await list({ bucket })).rows.map(r => r.id),
          [id],
        );
      await denied('workflow.listTasks', { pageSize: 101 }, 'INVALID_ARGUMENT');
      await denied('workflow.listTasks', { userId: 'another' }, 'INVALID_ARGUMENT');
      const { sampleId, nodeKey, expectedVersion } = first.rows[1];
      const target = { sampleId, nodeKey };
      const current = await call('workflow.currentNode', target);
      assert.equal(current.ok, true, JSON.stringify(current));
      const node = current.data as { title: string; expectedVersion: number; allowedActions: string[] };
      assert.equal(node.title, first.rows[1].title);
      assert.equal(node.expectedVersion, expectedVersion);
      assert.ok(node.allowedActions.includes('approve'));
      const approval = { ...target, expectedVersion, actionType: 'approve' };
      for (const answer of ['yes', 'no']) {
        const preview = await call('workflow.previewFields', {
          ...approval,
          payload: { supplier_risk_free: answer },
        });
        assert.equal(preview.ok, true, JSON.stringify(preview));
        const { fields } = preview.data as { fields: { field_key: string; required: boolean }[] };
        assert.equal(
          fields.some(f => f.field_key === 'risk_reason' && f.required),
          answer === 'no',
        );
      }
      const payload = { supplier_risk_free: 'yes', credentials_complete: 'yes' };
      const blocked = await call('workflow.executeAction', { ...approval, payload: { ...payload, supplier_risk_free: 'no' } }, 'approval-incomplete');
      assert.equal(blocked.ok, false);
      assert.equal(blocked.code, 'FIELD_REQUIRED');
      const complete = { ...approval, payload };
      const saved = await call('workflow.executeAction', complete, 'approval-complete');
      assert.equal(saved.ok, true, JSON.stringify(saved));
      assert.equal((await call('workflow.executeAction', complete, 'approval-complete')).ok, true);
      assert.equal((await pool.query("SELECT FROM senche.wf_form_submission WHERE task_id='ts2'")).rowCount, 1);
      assert.ok(!(await list({})).rows.some(r => r.id === 'ts2'));
      const info=await call('workflow.currentNode',{sampleId,nodeKey:'info_quality'});
      assert.equal(info.ok,true,JSON.stringify(info));
      const editor=info.data as {records:Record<string,unknown>;expectedVersion:number};
      assert.equal(Object.keys(editor.records).length,8);
      const update={sampleId,nodeKey:'info_quality',actionType:'update',expectedVersion:editor.expectedVersion,
        payload:{quality_result:'yes',quality_notes:'核对合格'}};
      const corrected=await call('workflow.executeAction',update,'quality-update');
      assert.equal(corrected.ok,true,JSON.stringify(corrected));
      const readback=await call('workflow.currentNode',{sampleId,nodeKey:'info_quality'});
      assert.equal((readback.data as {fields:{field_key:string;value:string}[]}).fields.find(f=>f.field_key==='quality_notes')?.value,'核对合格');
      const templates = await list({}, 'excel.listTemplates');
      assert.deepEqual(
        templates.rows.map(t => t.id),
        ['buyer_initial_list'],
      );
      assert.deepEqual((await list({ sampleId: 's1' }, 'excel.listTemplates')).rows, []);
      assert.ok(templates.rows.every(t => !('columns_json' in t) && !('source' in t)));
      const create = { templateId: 'buyer_initial_list', sampleIds: [] };
      await denied('excel.exportTemplate', { templateId: 'food_bom_form', sampleIds: ['s1'] }, 'FORBIDDEN');
      const downloaded = await call('excel.exportTemplate', create);
      assert.equal(downloaded.ok, true, JSON.stringify(downloaded));
      assert.equal(signed, 1);
      const { meta } = await inspectWorkbook([...files.values()][0], storage.secret);
      assert.equal(meta.target_node_key, 'N1_SUBMIT');
      assert.equal(meta.template_id, create.templateId);
      afterUpload = async () => {
        await pool.query("UPDATE senche.biz_excel_template SET version=version+1 WHERE id='buyer_initial_list'");
      };
      await denied('excel.exportTemplate', create, 'VERSION_CONFLICT');
      assert.equal(signed, 1);
      assert.equal(
        (await pool.query("SELECT FROM senche.sys_audit_log WHERE action='excel.exportTemplate'")).rowCount,
        1,
      );
      assert.equal((await pool.query("SELECT FROM senche.biz_excel_file WHERE purpose='template'")).rowCount, 1);
      // Only a compatible task is offered. A Web-only assignment must not open the same workbook.
      await pool.query(`
        UPDATE senche.biz_excel_template SET workflow_version_id=(
          SELECT active_version_id FROM senche.wf_definition WHERE id='standard-sample-v21'
        ) WHERE id='warehouse_inbound_list';
        UPDATE senche.wf_instance SET current_node_key='N6A_BUYER_DETAIL',
          state='{"activeNodes":["N6A_BUYER_DETAIL"],"completedNodes":[]}' WHERE id='i1';
        UPDATE senche.wf_task SET node_id='N6A_BUYER_DETAIL' WHERE id='ts1';
        INSERT INTO senche.wf_form_submission(id,task_id,form_version_id,actor_id,values_json,field_diffs,
          action_type,source_client,sample_version)
          SELECT 'round-a','ts1',active_version_id,'system-bootstrap',
          '{"storage_requirements":"冷藏保存"}','[]','update','web',2
          FROM senche.wf_form_schema WHERE id='standard-sample-form';
      `);
      // The N2 task can only submit. Neither update nor supplement is legal here.
      assert.deepEqual((await list({ sampleId: 's8' }, 'excel.listTemplates')).rows, []);
      const chosen = { templateId: 'warehouse_inbound_list', sampleIds: ['s1'], nodeKey: 'N6A_BUYER_DETAIL' };
      const scoped = (await list({ sampleId: 's1' }, 'excel.listTemplates')).rows;
      assert.equal(scoped.length, 1);
      assert.deepEqual(Object.keys(scoped[0].node_names ?? {}), [chosen.nodeKey]);
      afterUpload = async () => {};
      const file = await call('excel.exportTemplate', chosen);
      assert.equal(file.ok, true, JSON.stringify(file));
      const workbook = await inspectWorkbook([...files.values()].at(-1)!, storage.secret);
      assert.match(JSON.stringify(workbook.sheet.getSheetValues()), /冷藏保存/);
      await pool.query(`
        INSERT INTO senche.sys_role(id,name,data_scope) VALUES ('only-web','仅后台','ALL');
        INSERT INTO senche.sys_role_menu(id,role_id,menu_id)
          SELECT 'web-menu','only-web',id FROM senche.sys_menu WHERE client_scope='web' LIMIT 1;
        INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('web-role','system-bootstrap','only-web');
        UPDATE senche.wf_task SET assignee_role_id='only-web' WHERE id='ts1';
      `);
      assert.deepEqual((await list({ sampleId: 's1' }, 'excel.listTemplates')).rows, []);
      await denied('excel.exportTemplate', chosen, 'FORBIDDEN');
      assert.equal(signed, 2);
      await pool.query('UPDATE senche.biz_excel_template SET enabled=false WHERE workflow_version_id IS NOT NULL');
      assert.deepEqual((await list({}, 'excel.listTemplates')).rows, []);
      await denied('excel.exportTemplate', create, 'NOT_FOUND');
      await pool.query(`UPDATE senche.sys_role_menu SET deleted_at=now() WHERE role_id='super_admin'
      AND menu_id IN ('excel:template:download','sample:list:view')`);
      await denied('excel.listTemplates', {}, 'FORBIDDEN');
      await denied('excel.exportTemplate', create, 'FORBIDDEN');
      await denied('workflow.listTasks', {}, 'FORBIDDEN');
      await denied('workflow.currentNode', {sampleId:'s1',overview:true,stageKey:'N1_SUBMIT'}, 'FORBIDDEN');
      await denied('workflow.currentNode',download,'FORBIDDEN');
      assert.deepEqual(signedStageKeys,[[photo],[direct]]);
      // The same role assignment cannot bypass the buyer's SELF data scope.
      openId = 'fixture-native-task-external';
      identity = nativeIdentityDigest(appId, openId);
      await pool.query(`
      INSERT INTO senche.sys_user(id,name,status) VALUES ('buyer','外部买手','active');
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('buyer/role','buyer','external_buyer');
    `);
      await pool.query(
        `INSERT INTO senche.sys_user_identity(id,user_id,provider,appid,openid)
      VALUES ('buyer-binding','buyer','wechat_openid_sha256',$1,$2)`,
        [appId, identity],
      );
      assert.deepEqual((await list({})).rows, []);
      await denied('workflow.currentNode',{sampleId:'s4',overview:true},'FORBIDDEN');
      await pool.query("UPDATE senche.biz_sample SET owner_id='buyer' WHERE id='s4'");
      assert.equal(await stage('s4'),undefined);
      await denied('workflow.currentNode',{sampleId:'s4',overview:true,stageKey:'N1_SUBMIT'},'FORBIDDEN');
      assert.deepEqual(
        (await list({})).rows.map(r => [r.id, r.bucket]),
        [['ts4', 'supplement']],
      );
      await pool.query("INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('dual','buyer','warehouse_manager')");
      assert.equal(await stage('s4'),undefined);
      await denied('workflow.currentNode',{sampleId:'s4',overview:true,stageKey:'N1_SUBMIT'},'FORBIDDEN');
      await pool.query("UPDATE senche.sys_user_identity SET deleted_at=now() WHERE id='buyer-binding'");
      await denied('workflow.listTasks', {}, 'INVITE_REQUIRED');
    });
  },
);
