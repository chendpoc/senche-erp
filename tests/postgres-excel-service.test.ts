import { createTestActor } from './helpers/postgres.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { migrate } from '../packages/database/src/migrate.ts';
import { createPool, transaction } from '../packages/database/src/database.ts';
import { dispatchExcel } from '../packages/database/src/excel-service.ts';
type TestResult = {
  jobId: string;
  receiptUrl:string;
  url: string;
  fileId: string;
  committed: number;
  failed: number;
  passed: number;
  total: number;
  rows: { warnings: string[]; errors: string[]; column_key?: string }[];
};
interface TestCell {
  value: unknown;
  protection?: { locked?: boolean };
}
interface TestSheet {
  getCell(address: string | number, column?: number): TestCell;
  eachRow(fn: (row: { getCell(index: number): TestCell }) => void): void;
}
interface TestBook {
  getWorksheet(name: string): TestSheet;
}
const Excel = createRequire(import.meta.url)('../tools/node_modules/exceljs');
test(
  'Excel jobs use signed templates, stage required attachments, recheck live scope/version and preview 1000 PG records',
  { skip: !process.env.PG_TEST_URL },
  async (ctx) => {
    const url = new URL(process.env.PG_TEST_URL!),
      database = 'excel_service_' + randomBytes(6).toString('hex');
    const control = createPool({ DATABASE_URL: url.href });
    await control.query('CREATE DATABASE ' + database);
    url.pathname = '/' + database;
    const pool = createPool({ DATABASE_URL: url.href });
    try {
      await migrate(pool);
      const files = new Map<string, Buffer>(),
        storage = {
          workspaceId: 'local',
          secret: 'benchmark-workbook-secret'.repeat(2),
          upload: async (path: string, bytes: Buffer) => {
            const id = 'cloud://fixture/' + path;
            files.set(id, bytes);
            return id;
          },
          url: async (id: string) => id,
        };
      const actor = createTestActor();
      const call = <T = TestResult>(action: string, input: unknown, user = actor) =>
        transaction(pool, (tx) =>
          dispatchExcel(tx, user, 'excel.' + action, input, storage),
        ) as Promise<T>;
      const name = {
        field_key: 'name',
        label: '名称',
        type: 'short_text',
        storage_target: 'column:name',
        excel_column_key: 'name',
      };
      const note = {
        field_key: 'note',
        label: '备注',
        type: 'short_text',
        storage_target: 'extra:note',
        excel_column_key: 'note',
      };
      const code = {
        field_key: 'sample_code',
        label: '编码',
        type: 'short_text',
        storage_target: 'column:code',
        excel_column_key: 'sample_code',
      };
      const graph = {
        nodes: [
          {
            node_key: 'work',
            title: 'Work',
            kind: 'start',
            stage_code: 'work',
            assignee_policy: { kind: 'owner' },
            form_version_id: 'bench/fv',
            allowed_actions: ['update', 'supplement', 'submit'],
            field_permissions: { name: 'readonly', note: 'editable', sample_code: 'readonly' },
          },
          {
            node_key: 'end',
            title: 'End',
            kind: 'end',
            stage_code: 'end',
            allowed_actions: [],
            assignee_policy: { kind: 'owner' },
            field_permissions: {},
          },
        ],
        transitions: [{ from: 'work', to: 'end' }],
      };
      await transaction(pool, async (tx) => {
        await tx.query("UPDATE sys_user SET status='active' WHERE id='system-bootstrap'");
        await tx.query("INSERT INTO biz_category(id,name) VALUES('fresh-test','分类')");
        await tx.query("INSERT INTO wf_definition(id,name,state) VALUES('bench','Bench','active')");
        await tx.query("INSERT INTO wf_form_schema(id,name) VALUES('bench/f','F')");
        await tx.query(
          "INSERT INTO wf_form_version(id,schema_id,number,snapshot) VALUES('bench/fv','bench/f',1,$1)",
          [JSON.stringify({ fields: [name, note, code] })],
        );
        await tx.query(
          "INSERT INTO wf_definition_version(id,definition_id,number,snapshot) VALUES('bench/v','bench',1,$1)",
          [JSON.stringify(graph)],
        );
        await tx.query("UPDATE wf_definition SET active_version_id='bench/v' WHERE id='bench'");
        await tx.query(
          "INSERT INTO biz_sample(id,code,name,status,owner_id) SELECT 's'||n,'CODE'||n,'Sample '||n,'work','system-bootstrap' FROM generate_series(1,1000) n",
        );
        await tx.query(
          `INSERT INTO wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key) SELECT 'i'||n,'s'||n,'bench/v','active','{"activeNodes":["work"],"completedNodes":[]}',true,'work' FROM generate_series(1,1000) n`,
        );
        await tx.query(
          "INSERT INTO wf_task(id,instance_id,node_id,assignee_user_id,status) SELECT 't'||n,'i'||n,'work','system-bootstrap','active' FROM generate_series(1,1000) n",
        );
      });
      const columns = [code, name, note].map((f, i) => ({
        col_index: i + 1,
        field_key: f.field_key,
        column_key: f.field_key,
        header_label: f.label,
        is_key_column: i === 0,
        is_editable: i === 2,
      }));
      const args = {
        template_code: 'bench',
        name: 'Bench',
        expectedVersion: 0,
        workflow_version_id: 'bench/v',
        target_node_key: 'work',
        mode: 'batch_update',
        columns_json: columns,
      };
      await assert.rejects(
        call('saveTemplate', {
          ...args,
          columns_json: columns.map((c, i) => ({ ...c, is_editable: i > 0 })),
        }),
        { code: 'COLUMN_FORBIDDEN' },
      );
      const savedTemplate = await call<{ version: number }>('saveTemplate', args);
      const templates = await call<{ rows: { id: string }[] }>('listTemplates', { page: 1, pageSize: 100 });
      assert.ok(templates.rows.some((template) => template.id === 'bench'));
      const disabled = await call<{ enabled: boolean; version: number }>('toggleTemplate', {
        id: 'bench', expectedVersion: savedTemplate.version, enabled: false,
      });
      assert.equal(disabled.enabled, false);
      const enabledTemplates = await call<{ rows: { id: string }[] }>('listTemplates', { page: 1, pageSize: 100 });
      assert.ok(!enabledTemplates.rows.some((template) => template.id === 'bench'));
      const allTemplates = await call<{ rows: { id: string; enabled: boolean }[] }>('listTemplates', {
        page: 1, pageSize: 100, includeDisabled: true,
      });
      assert.equal(allTemplates.rows.find((template) => template.id === 'bench')?.enabled, false);
      const enabled = await call<{ enabled: boolean }>('toggleTemplate', {
        id: 'bench', expectedVersion: disabled.version, enabled: true,
      });
      assert.equal(enabled.enabled, true);
      async function edited(
        templateId: string,
        sampleIds: string[] | undefined,
        fn: (sheet: TestSheet, book: TestBook) => void,
        user = actor,
      ) {
        const x = await call('exportTemplate', { templateId, sampleIds }, user),
          book = new Excel.Workbook();
        await book.xlsx.load(files.get(x.url));
        fn(book.worksheets[0], book);
        return Buffer.from(await book.xlsx.writeBuffer()).toString('base64');
      }
      const batch = await edited('bench', undefined, (s) => {
        for (let i = 2; i <= 1001; i++) s.getCell(i, 3).value = 'new note';
      });
      const began = performance.now();
      const perf = await call('previewImport', { templateId: 'bench', contentBase64: batch });
      const elapsed = Math.round(performance.now() - began);
      ctx.diagnostic(
        '1000 rows with signed archive verification, ExcelJS parsing, authorization, receipt generation and PostgreSQL logging: ' +
          elapsed +
          'ms',
      );
      assert.deepEqual([perf.total, perf.passed, perf.failed], [1000, 1000, 0]);
      assert.ok(elapsed < 10000);
      const failedFile=await edited('bench',['s4'],s=>{ s.getCell('B2').value='invalid name'; s.getCell('C2').value='retain for correction'; });
      const failedJob=await call('previewImport',{templateId:'bench',contentBase64:failedFile});
      assert.equal(failedJob.failed,1);
      const receiptText=async(file:string)=>{
        const book=new Excel.Workbook(); await book.xlsx.load(files.get(file));
        return JSON.stringify(book.worksheets[0].getSheetValues());
      };
      const firstReceipt=await receiptText(failedJob.receiptUrl);
      assert.match(firstReceipt,/retain for correction/);
      assert.match(firstReceipt,/invalid name/);
      await transaction(pool,tx=>tx.query("UPDATE wf_task SET assignee_user_id=NULL WHERE id='t4'"));
      const narrowed=await call('getJob',{jobId:failedJob.jobId});
      assert.notEqual(narrowed.receiptUrl,failedJob.receiptUrl);
      assert.deepEqual(narrowed.rows[0].errors,['SCOPE_OR_NODE_MISMATCH']);
      assert.doesNotMatch(await receiptText(narrowed.receiptUrl),/invalid name|retain for correction|CODE4/);
      await transaction(pool,tx=>tx.query("UPDATE wf_task SET assignee_user_id='system-bootstrap' WHERE id='t4'"));
      const tampered = await edited('bench', ['s1', 's2'], (s) => {
        s.getCell('B2').value = 'forged';
        s.getCell('C3').value = 'approved';
      });
      const result = await call('previewImport', { templateId: 'bench', contentBase64: tampered });
      assert.equal(result.failed, 1);
      assert.ok(result.rows[0].errors.includes('READONLY_COLUMN_TAMPERED'));
      const jobs = await call<{ rows: { jobId: string; status: string }[] }>('listJobs', { page: 1, pageSize: 100 });
      assert.equal(jobs.rows.find((job) => job.jobId === result.jobId)?.status, 'previewed');
      await assert.rejects(call('commitImport', { jobId: result.jobId, commitMode: 'atomic' }), {
        code: 'INVALID_ROWS',
      });
      const once = await call('commitImport', { jobId: result.jobId, commitMode: 'partial' });
      assert.equal(once.committed, 1);
      assert.deepEqual(await call('commitImport', { jobId: result.jobId, commitMode: 'partial' }), once);
      const audit = await transaction(pool, (tx) =>
        tx.query("SELECT source_client,field_diffs FROM wf_form_submission WHERE task_id='t2'"),
      );
      assert.equal(audit.rowCount, 1);
      assert.equal(audit.rows[0].source_client, 'excel_import');
      const sample = await edited('bench', ['s1', 's3'], (s) => {
        s.getCell('C2').value = 'a';
        s.getCell('C3').value = 'b';
      });
      const stale = await call('previewImport', { templateId: 'bench', contentBase64: sample });
      await transaction(pool, (tx) => tx.query("UPDATE biz_sample SET version=version+1 WHERE id='s3'"));
      await assert.rejects(call('commitImport', { jobId: stale.jobId, commitMode: 'atomic' }), {
        code: 'CONFLICT_VERSION_MISMATCH',
      });
      assert.equal(
        (await transaction(pool, (tx) => tx.query("SELECT extra_data FROM biz_sample WHERE id='s1'"))).rows[0]
          .extra_data.note,
        undefined,
      );
      await transaction(pool, (tx) => tx.query("UPDATE wf_task SET status='completed' WHERE id='t3'"));
      const staleInput = await call('previewImport', { templateId: 'bench', contentBase64: sample });
      assert.ok(staleInput.rows[1].errors.includes('SCOPE_OR_NODE_MISMATCH'));
      const attach = async (fieldKey: string, fileName: string, bytes: Buffer) =>
        (
          await call('stageAttachment', {
            templateId: 'buyer_initial_list',
            fieldKey,
            fileName,
            contentBase64: bytes.toString('base64'),
          })
        ).fileId;
      const img = await attach('product_images', 'a.png', Buffer.from('89504e470d0a1a0a', 'hex')),
        pdf = await attach('factory_credentials', 'a.pdf', Buffer.from('%PDF-test'));
      const supplied: Record<string, unknown> = {
        name: '实物 A',
        supplier: '制造厂',
        category_id: 'fresh-test',
        product_images: img,
        product_parameters: '规格一',
        sample_quantity: 2,
        buyer_quoted_price: 18,
        factory_credentials: pdf,
        organization_code: 'CODE',
        factory_capacity: '100件',
        buyer_channel: 'internal',
      };
      const seed = await edited('buyer_initial_list', undefined, (s, b) => {
        const meta = b.getWorksheet('_meta');
        let keys: string[] = [];
        meta.eachRow((r) => {
          if (r.getCell(1).value === 'column_keys') keys = JSON.parse(String(r.getCell(2).value));
        });
        keys.forEach((k, i) => {
          if (k in supplied) s.getCell(2, i + 1).value = supplied[k];
        });
      });
      const created = await call('previewImport', {
        templateId: 'buyer_initial_list',
        contentBase64: seed,
        categoryId: 'fresh-test',
      });
      assert.equal(created.passed, 1, JSON.stringify(created.rows));
      assert.equal((await call('commitImport', { jobId: created.jobId, commitMode: 'atomic' })).committed, 1);
      const fresh = await transaction(pool, (tx) =>
        tx.query(`SELECT s.id,s.status,s.extra_data FROM biz_sample s WHERE name='实物 A'`),
      );
      assert.equal(fresh.rowCount, 1);
      assert.equal(fresh.rows[0].status, 'N2_WAREHOUSE_IN');
      assert.match(fresh.rows[0].extra_data.qr_code, /^SENCHE:SQ1:/);
      assert.equal(
        (
          await transaction(pool, (tx) =>
            tx.query('SELECT file_id FROM wf_field_attachment WHERE sample_id=$1', [fresh.rows[0].id]),
          )
        ).rowCount,
        2,
      );

      const reviewer = { userId: 'reviewer', clientScope: 'web' as const };
      await transaction(pool, async (tx) => {
        await tx.query("INSERT INTO sys_user(id,name,status) VALUES('reviewer','核价','active')");
        await tx.query(
          "INSERT INTO sys_user_role(id,user_id,role_id) VALUES ('pricing/grant','reviewer','pricing_food')",
        );
        await tx.query("INSERT INTO biz_category(id,name) VALUES('food-test','食品饮料')");
        await tx.query(
          "INSERT INTO biz_sample(id,code,name,status,owner_id,category_id,extra_data) VALUES ('bom','BX','食品','N6A_BUYER_DETAIL','system-bootstrap','food-test',$1)",
          [JSON.stringify({ owner_name: 'CONFIDENTIAL', buyer_phone: '13812345678' })],
        );
        await tx.query(`INSERT INTO wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
          VALUES ('bomInstance','bom','standard-sample-v1/1','active','{"activeNodes":["N6A_BUYER_DETAIL","N6B_PRICING_BOM"],"completedNodes":[]}',true,'N6A_BUYER_DETAIL')`);
        await tx.query(
          "INSERT INTO wf_task(id,instance_id,node_id,status,assignee_user_id,assignee_role_id) VALUES ('bomA','bomInstance','N6A_BUYER_DETAIL','active','system-bootstrap',null),('bomB','bomInstance','N6B_PRICING_BOM','active',null,'pricing_food')",
        );
      });
      for (const [user, side] of [
        [actor, 'buyer'],
        [reviewer, 'pricing'],
      ] as const) {
        const qty = side === 'buyer' ? 'D9' : 'K9',
          price = side === 'buyer' ? 'F9' : 'M9';
        const bytes = await edited(
          'food_bom_form',
          ['bom'],
          (s) => {
            assert.equal(s.getCell(qty).protection?.locked, false);
            assert.notEqual(s.getCell(side === 'buyer' ? 'K9' : 'D9').protection?.locked, false);
            assert.notEqual(s.getCell(side === 'buyer' ? 'J9' : 'O9').protection?.locked, false);
            if (side === 'pricing') {
              assert.equal(s.getCell('D9').value, 2);
              assert.equal(s.getCell('F9').value, 3.5);
              assert.ok((s.getCell('J9').value as {formula:string}).formula.includes('D9'));
              const total = s.getCell('J69');
              total.value = { ...(total.value as {formula:string}), result: 7 };
            }
            s.getCell(qty).value = 2;
            s.getCell(price).value = side === 'buyer' ? 3.5 : 4.5;
          },
          user,
        );
        const preview = await call(
          'previewImport',
          { templateId: 'food_bom_form', contentBase64: bytes },
          user,
        );
        assert.equal(preview.passed, 1, JSON.stringify(preview.rows));
        assert.ok(!preview.rows[0].warnings.includes('FORMULA_CACHE_DIFFERENCE:J69'));
        await call('commitImport', { jobId: preview.jobId, commitMode: 'atomic' }, user);
      }
      const bom = await transaction(pool, (tx) =>
        tx.query("SELECT extra_data FROM biz_sample WHERE id='bom'"),
      );
      assert.equal(bom.rows[0].extra_data.buyer_bom_totals.calculated_cells.J9, 7);
      assert.equal(bom.rows[0].extra_data.buyer_bom_totals.supply_price, 7);
      assert.equal(bom.rows[0].extra_data.buyer_bom_quote, 7);
      assert.equal(bom.rows[0].extra_data.pricing_guidance_price, 9);
      const foodCells = bom.rows[0].extra_data.pricing_bom_totals.calculated_cells;
      assert.equal(foodCells.O9, 9);
      assert.ok(!Object.hasOwn(foodCells, 'J9') && !Object.hasOwn(foodCells, 'J69'));
      assert.ok(!Object.hasOwn(bom.rows[0].extra_data.buyer_bom_totals.calculated_cells, 'O69'));
      const forged = await edited(
        'food_bom_form',
        ['bom'],
        (s) => {
          s.getCell('D9').value = 99;
        },
        reviewer,
      );
      const blocked = await call(
        'previewImport',
        { templateId: 'food_bom_form', contentBase64: forged },
        reviewer,
      );
      assert.equal(blocked.rows[0].errors[0], 'READONLY_CELL_TAMPERED');
      await transaction(pool, tx => tx.query("UPDATE biz_sample SET extra_data=extra_data || jsonb_build_object('buyer_bom_format','file') WHERE id='bom'"));
      await edited('food_bom_form', ['bom'], sheet => {
        assert.equal(sheet.getCell('D9').value, null);
        assert.equal(sheet.getCell('F9').value, null);
        assert.equal(sheet.getCell('M9').value, 4.5);
      }, reviewer);
      await assert.rejects(
        call('exportTemplate', { templateId: 'non_food_bom_form', sampleIds: ['bom'] }, reviewer),
        { code: 'CATEGORY_TEMPLATE_MISMATCH' },
      );
      // A nonfood pricing-only task has persisted buyer inputs outside the projected form.
      await transaction(pool, async tx => {
        await tx.query("INSERT INTO sys_user_role(id,user_id,role_id) VALUES ('nonfood/grant','reviewer','pricing_nonfood')");
        await tx.query("INSERT INTO biz_category(id,name) VALUES('nonfood-test','日用品')");
        await tx.query("INSERT INTO biz_sample(id,code,name,status,owner_id,category_id,extra_data) VALUES ('nonfood','NX','非食品','N6B_PRICING_BOM','system-bootstrap','nonfood-test',$1)",
          [JSON.stringify({ buyer_bom_format:'file', buyer_bom_lines:JSON.stringify({ F7:100, H7:1234 }) })]);
        await tx.query(`INSERT INTO wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
          VALUES ('nonfoodInstance','nonfood','standard-sample-v1/1','active','{"activeNodes":["N6B_PRICING_BOM"],"completedNodes":[]}',true,'N6B_PRICING_BOM')`);
        await tx.query("INSERT INTO wf_task(id,instance_id,node_id,status,assignee_role_id) VALUES ('nonfoodTask','nonfoodInstance','N6B_PRICING_BOM','active','pricing_nonfood')");
      });
      const nonfood = await edited('non_food_bom_form',['nonfood'], sheet => {
        assert.equal(sheet.getCell('H7').value, null);
        sheet.getCell('M7').value = 100;
        sheet.getCell('O7').value = 10;
      }, reviewer);
      const nonfoodJob = await call('previewImport', {templateId:'non_food_bom_form',contentBase64:nonfood},reviewer);
      assert.equal(nonfoodJob.passed,1,JSON.stringify(nonfoodJob.rows));
      await call('commitImport',{jobId:nonfoodJob.jobId,commitMode:'atomic'},reviewer);
      const saved = (await transaction(pool, tx => tx.query("SELECT extra_data FROM biz_sample WHERE id='nonfood'"))).rows[0].extra_data;
      assert.equal(saved.pricing_bom_totals.calculated_cells.Q7, 1);
      assert.ok(!Object.hasOwn(saved.pricing_bom_totals.calculated_cells, 'J7'));
      assert.ok(!Object.hasOwn(saved.pricing_bom_totals.calculated_cells, 'J58'));
      assert.equal(JSON.parse(saved.buyer_bom_lines).H7, 1234);
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + database );
      await control.end();
    }
  },
);
