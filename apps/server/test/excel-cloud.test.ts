import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import { testWorkspaceId as workspace } from '@senche/scripts/fixtures/workspace.ts';
import { migrationStatement } from '@senche/scripts/migrate-shared.ts';
import { migrate, migrationDirectory } from '@senche/database/migrate';
import { inspectWorkbook } from '@senche/database/excel-workbook';
import { createPool } from '@senche/database/database';
import type { AuthRequest } from '../src/auth.guard.js';
import type { Runtime } from '../src/runtime.js';
import { StageTwoService } from '../src/stage-two.service.js';
import { ExcelService } from '../src/excel.service.js';
import { ExcelWorkflowService } from '../src/excel-workflow.service.js';

test(
  'Cloud workbooks use scoped RPC, immutable versions and transactional import',
  { skip: !process.env.PG_TEST_URL },
  async (testContext) => {
    const url = new URL(process.env.PG_TEST_URL!);
    const db = 'cloud_excel_' + randomUUID().replaceAll('-', '');
    const control = createPool({ DATABASE_URL: url.href });
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    testContext.after(async () => {
      await pool.end();
      await control.query('DROP DATABASE ' + db);
      await control.end();
    });

    await migrate(pool);
    const dir = migrationDirectory(true);
    for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      await pool.query(
        migrationStatement({
          name: 'shared/' + name,
          sql: await readFile(new URL(name, dir), 'utf8'),
        }),
      );
    }
    const token = randomUUID(),
      secret = 'workbook-fixture'.repeat(3);
    await pool.query(`INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('${workspace}');
    UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
    INSERT INTO senche.biz_category(id,name) VALUES('fresh-test','分类');
    INSERT INTO senche.biz_sample(id,name,code,status,owner_id) VALUES('one','原名称','C1','stored','system-bootstrap')`);
    await pool.query(
      "INSERT INTO senche.sys_user_access_token(id,user_id,client_scope,token_digest,expires_at) VALUES('web','system-bootstrap','web',$1,now()+interval '1 hour')",
      [createHash('sha256').update(token).digest('hex')],
    );
    await pool.query(`WITH updated(snapshot) AS (
      SELECT jsonb_set(v.snapshot,'{nodes}',jsonb_agg(CASE WHEN node->>'node_key'='N2_WAREHOUSE_IN'
        THEN jsonb_set(node,'{assignee_policy}','{"kind":"role","id":"warehouse_operator","routes":{"warehouse_operator":"warehouse_operator","quality_control":"quality_control"}}'::jsonb)
        ELSE node END ORDER BY position))
      FROM senche.wf_definition_version v,jsonb_array_elements(v.snapshot->'nodes') WITH ORDINALITY AS item(node,position)
      WHERE id='standard-sample-v1/1' GROUP BY v.snapshot
    )
    INSERT INTO senche.wf_definition_version(id,definition_id,number,snapshot)
    SELECT 'standard-sample-v1/2','standard-sample-v1',2,updated.snapshot FROM updated;
    UPDATE senche.wf_definition SET active_version_id='standard-sample-v1/2' WHERE id='standard-sample-v1';
    UPDATE senche.biz_excel_template SET workflow_version_id='standard-sample-v1/2' WHERE workflow_version_id='standard-sample-v1/1'`);
    const objects = new Map<string, Buffer>();
    const storage = {
      async upload(path: string, b: Buffer) {
        const id = 'cloud://test/' + path;
        objects.set(id, b);
        return id;
      },
      async read(id: string) {
        return objects.get(id)!;
      },
      async temporaryUrl(id: string, age: number) {
        assert.equal(age, 300);
        assert.ok(objects.has(id));
        return id;
      },
      async remove(id: string) {
        objects.delete(id);
      },
    };
    let dbError: unknown;
    const rt = {
      workspace,
      excelSecret: secret,
      phoneSecret: secret,
      shared: {
        apiKey: 'fixture',
        request: async (url: string, opts: RequestInit) => {
          assert.match(url, /rpc\/senche_material_v1$/);
          const b = JSON.parse(String(opts.body));
          const client = await pool.connect();
          try {
            await client.query('SET ROLE service_role');
            const result = await client.query(
              'SELECT public.senche_material_v1($1,$2,$3,$4,$5,$6,$7) data',
              [
                b.workspace,
                b.access_hash,
                b.client,
                b.operation,
                b.input,
                b.request_key,
                b.fingerprint,
              ],
            );
            return Response.json(result.rows[0].data);
          } catch (e) {
            if (e instanceof Error && 'code' in e && e.code === 'P0001')
              return Response.json({ code: e.code, message: e.message }, { status: 400 });
            dbError = e;
            throw e;
          } finally {
            await client.query('RESET ROLE');
            client.release();
          }
        },
      },
    } as unknown as Runtime;
    const req = {
      principal: {
        permissions: ['sample:import:xlsx', 'sample:export:xlsx'],
        userId: 'system-bootstrap',
        clientScope: 'web',
      },
      method: 'POST',
      auth: { accessToken: token, client: 'web' },
      get: () => randomUUID(),
    } as unknown as AuthRequest;
    const stage = new StageTwoService(rt),
      files = new ExcelService(rt, stage, storage),
      svc = new ExcelWorkflowService(rt, storage, stage, files);
    const templateId = 'buyer_initial_list';
    const call = async (action: string, input: Record<string, unknown>) =>
      (await svc.run(req, 'excel.' + action, input)).data as {
        rows: Record<string, unknown>[];
        url: string;
        fileId: string;
        jobId: string;
        passed: number;
        committed: number;
        receiptUrl: string;
      };
    try {
      const list = await call('listTemplates', { includeDisabled: true });
      assert.equal(list.rows.length, 4);
      assert.ok(
        list.rows.every(
          (row) =>
            typeof row.target_node_name === 'string' &&
            typeof row.workflow_definition_id === 'string' &&
            row.workflow_number === 2,
        ),
      );
      assert.ok(
        (list.rows[0].columns_json as { header_label?: string; field_label?: string }[]).every(
          (column) => Boolean(column.header_label || column.field_label),
        ),
      );
      for (const other of list.rows.filter((row) => row.id !== templateId)) {
        await call('saveTemplate', { ...other, expectedVersion: other.version });
      }
      const t = list.rows.find((v) => v.id === templateId)!;
      const original = await call('exportTemplate', { templateId });
      const book = await inspectWorkbook(await storage.read(original.url), secret);
      book.sheet.getColumn(1).width = 37;
      book.sheet.getCell('A1').value = '测试标题';
      const encode = async () =>
        Buffer.from(await book.sheet.workbook.xlsx.writeBuffer()).toString('base64');
      const change = { ...t, expectedVersion: t.version, contentBase64: await encode() };
      await call('saveTemplate', change);
      await assert.rejects(call('saveTemplate', change));
      const next = await call('exportTemplate', { templateId });
      assert.notEqual(next.url, original.url);
      const updated = await inspectWorkbook(await storage.read(next.url), secret);
      assert.equal(updated.sheet.getColumn(1).width, 37);
      assert.match(updated.sheet.getCell('A1').text, /测试标题/);
      assert.equal(updated.meta.template_version, book.meta.template_version + 1);
      const attach = async (fieldKey: string, fileName: string, bytes: Buffer) =>
        (
          await call('stageAttachment', {
            templateId,
            fieldKey,
            fileName,
            contentBase64: bytes.toString('base64'),
          })
        ).fileId;
      const data: Record<string, string | number> = {
        name: '实物 A',
        supplier: '制造厂',
        category_id: 'fresh-test',
        product_images: await attach(
          'product_images',
          'a.png',
          Buffer.from('89504e470d0a1a0a', 'hex'),
        ),
        product_parameters: '规格一',
        sample_quantity: 2,
        buyer_quoted_price: 18,
        factory_credentials: await attach('factory_credentials', 'a.pdf', Buffer.from('%PDF-test')),
        organization_code: 'CODE',
        factory_capacity: '100件',
        buyer_channel: 'internal',
      };
      updated.meta.column_keys.forEach((k, i) => {
        if (k in data) updated.sheet.getCell(2, i + 1).value = data[k];
      });
      const upload = {
        templateId,
        contentBase64: Buffer.from(await updated.sheet.workbook.xlsx.writeBuffer()).toString(
          'base64',
        ),
        categoryId: 'fresh-test',
      };
      const preview = await call('previewImport', upload);
      assert.equal(preview.passed, 1, JSON.stringify(preview.rows));
      const commit = { jobId: preview.jobId, commitMode: 'atomic' };
      await pool.query(
        "UPDATE senche.sys_role_menu SET deleted_at=now() WHERE menu_id='sample:import:xlsx'",
      );
      await assert.rejects(call('commitImport', commit), { code: 'FORBIDDEN' });
      await pool.query(
        "UPDATE senche.sys_role_menu SET deleted_at=null WHERE menu_id='sample:import:xlsx'",
      );
      assert.equal(
        (await pool.query("SELECT FROM senche.biz_sample WHERE name='实物 A'")).rowCount,
        0,
      );
      assert.equal((await call('commitImport', commit)).committed, 1);
      assert.equal((await call('commitImport', commit)).committed, 1);
      assert.equal((await call('previewImport', upload)).jobId, preview.jobId);
      updated.sheet.getCell(2, updated.meta.column_keys.indexOf('name') + 1).value =
        '新版本前的样品';
      const stale = await call('previewImport', {
        templateId,
        contentBase64: Buffer.from(await updated.sheet.workbook.xlsx.writeBuffer()).toString(
          'base64',
        ),
        categoryId: 'fresh-test',
      });
      await call('saveTemplate', {
        ...t,
        expectedVersion: updated.meta.template_version,
        contentBase64: Buffer.from(await updated.sheet.workbook.xlsx.writeBuffer()).toString(
          'base64',
        ),
      });
      await assert.rejects(call('commitImport', { jobId: stale.jobId, commitMode: 'atomic' }), {
        code: 'VERSION_CONFLICT',
      });
      assert.equal(
        (await pool.query("SELECT FROM senche.biz_excel_file WHERE purpose='source'")).rowCount,
        2,
      );
      const created = await pool.query(
        "SELECT status,extra_data FROM senche.biz_sample WHERE name='实物 A'",
      );
      assert.equal(created.rowCount, 1);
      assert.equal(created.rows[0].status, 'N2_WAREHOUSE_IN');
      assert.match(created.rows[0].extra_data.qr_code, /^SENCHE:SQ1:/);
      const roles = await pool.query(`SELECT t.assignee_role_id FROM senche.wf_task t
        JOIN senche.wf_instance i ON i.id=t.instance_id
        JOIN senche.biz_sample s ON s.id=i.sample_id
        WHERE s.name='实物 A' AND t.node_id='N2_WAREHOUSE_IN' ORDER BY t.assignee_role_id`);
      assert.deepEqual(
        roles.rows.map((row) => row.assignee_role_id),
        ['quality_control', 'warehouse_operator'],
      );
      assert.ok((await call('getJob', { jobId: preview.jobId })).receiptUrl);
      const basic = await files.cloudExport(req, 'template', { sampleIds: ['one'] });
      const ledger = await inspectWorkbook(await storage.read(basic.data.url), secret);
      ledger.sheet.getCell('B2').value = '新名称';
      const check = await files.preview(req, {
        contentBase64: Buffer.from(await ledger.sheet.workbook.xlsx.writeBuffer()).toString(
          'base64',
        ),
      });
      await files.commit(req, { jobId: check.jobId, commitMode: 'atomic' });
      assert.ok(
        (await call('getJob', { jobId: check.jobId, templateId: 'buyer_basics_v1' })).receiptUrl,
      );
      await files.cloudExport(req, 'ledger', { limit: 100 });
      req.method = 'GET';
      const history = (await files.history(req)).data as { object_id: string }[];
      assert.ok(history.some((x) => x.object_id === check.jobId));
      assert.ok(history.some((x) => x.object_id === preview.jobId));
      assert.deepEqual(
        (
          await pool.query('SELECT DISTINCT purpose FROM senche.biz_excel_file ORDER BY purpose')
        ).rows.map((r) => r.purpose),
        ['import', 'ledger', 'receipt', 'source', 'template'],
      );
    } catch (e) {
      throw dbError ?? e;
    }
  },
);
