import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createPool } from '@senche/warehouse/postgres/database';
import { migrate } from '@senche/warehouse/postgres/migrate';
import {
  buildWorkbook,
  inspectWorkbook,
  parseImport,
} from '@senche/warehouse/postgres/excel-workbook';
import type { WorkbookRow, WorkbookSpec } from '@senche/warehouse/postgres/excel-workbook';
import type * as ExcelJS from 'exceljs' with { 'resolution-mode': 'require' };
import { basicExcelColumns } from '../src/excel.service.js';

const require = createRequire(import.meta.url);
const secret = 'stage-three-workbook-secret'.repeat(2);
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

test(
  'fixed ledger workbook verifies signatures, rejects readonly tampering and commits in two phases',
  {
    skip: !process.env.PG_TEST_URL,
  },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: url.href });
    const database = 'excel_stage_' + randomBytes(8).toString('hex');
    await control.query('CREATE DATABASE ' + database);
    url.pathname = '/' + database;
    const pool = createPool({ DATABASE_URL: url.href });
    const workspace = '65bfcd63b4754c74';
    const reads = new Set(['excel.templateContext', 'excel.ledger']);
    async function act(actor: string, operation: string, input: Record<string, unknown>) {
      const read = reads.has(operation);
      const result = await pool.query(
        'SELECT senche.stage_material_v1($1,$2,$3,$4,$5,$6,$7) AS result',
        [
          workspace,
          actor,
          'web',
          operation,
          input,
          read ? null : randomUUID(),
          read ? null : hash(JSON.stringify(input)),
        ],
      );
      return result.rows[0].result;
    }
    try {
      await migrate(pool);
      await pool.query(`INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('${workspace}');
      UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.biz_category(id,name) VALUES ('cat','品类');
      INSERT INTO senche.biz_supplier(id,name) VALUES ('supplier','供应商');
      INSERT INTO senche.biz_shelf(id,code,name,warehouse_id) VALUES ('shelf','S','货架','${workspace}');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,category_id,supplier_id)
        VALUES ('sample','S1','原名称','stored','system-bootstrap','cat','supplier');
      INSERT INTO senche.biz_receipt_batch(id,sample_id,quantity,state,received_by,confirmed_by,confirmed_at,original_shelf_id)
        VALUES ('receipt','sample',1,'confirmed','system-bootstrap','system-bootstrap',now(),'shelf')`);
      const context = (await act('system-bootstrap', 'excel.templateContext', {
        sampleIds: ['sample'],
      })) as {
        rows: WorkbookRow[];
        choices: { supplier_id: string[]; category_id: string[] };
      };
      const spec: WorkbookSpec = {
        template_id: 'buyer_basics_v1',
        template_version: 1,
        workflow_version_id: 'v1',
        target_node_key: 'BASIC',
        mode: 'batch_update',
        layout_type: 'list_table',
        tamper_policy: 'reject_row',
        audience: hash(JSON.stringify([workspace, 'system-bootstrap'])),
        columns: basicExcelColumns.map((column) =>
          column.field_key === 'supplier_id' || column.field_key === 'category_id'
            ? { ...column, options: context.choices[column.field_key] }
            : column,
        ),
      };
      async function edited(change: (sheet: ExcelJS.Worksheet) => void) {
        const initial = await buildWorkbook(spec, context.rows, secret);
        const { Workbook } = require('exceljs') as typeof ExcelJS;
        const book = new Workbook();
        await book.xlsx.load(initial as unknown as Parameters<typeof book.xlsx.load>[0]);
        change(book.worksheets[0]);
        return Buffer.from(await book.xlsx.writeBuffer());
      }
      async function rows(bytes: Buffer) {
        return parseImport(await inspectWorkbook(bytes, secret), spec, context.rows).map((row) => ({
          ...row,
          status: row.errors.length ? 'invalid' : 'valid',
          field_diffs: [],
        }));
      }
      const validBytes = await edited((sheet) => {
        sheet.getCell('B2').value = '导入后的名称';
      });
      const validRows = await rows(validBytes);
      assert.equal(validRows[0].payload.name, '导入后的名称');
      const jobId = randomUUID();
      const preview = await act('system-bootstrap', 'excel.previewImport', {
        jobId,
        fileHash: hash(validBytes),
        receiptFileId: 'test/receipt.xlsx',
        rows: validRows,
      });
      assert.deepEqual([preview.total, preview.passed, preview.failed], [1, 1, 0]);
      assert.deepEqual(
        await act('system-bootstrap', 'excel.previewImport', {
          jobId,
          fileHash: hash(validBytes),
          receiptFileId: 'test/receipt.xlsx',
          rows: validRows,
        }),
        preview,
      );
      assert.equal(
        (
          await pool.query(
            'SELECT count(*)::int AS count FROM senche.biz_excel_import_job WHERE id=$1',
            [jobId],
          )
        ).rows[0].count,
        1,
      );
      const committed = await act('system-bootstrap', 'excel.commitImport', {
        jobId,
        commitMode: 'atomic',
      });
      assert.equal(committed.committed, 1);
      assert.equal(
        (await pool.query("SELECT name,version FROM senche.biz_sample WHERE id='sample'")).rows[0]
          .name,
        '导入后的名称',
      );
      const excelAudit = await pool.query(`SELECT detail FROM senche.sys_audit_log
        WHERE object_id='sample' AND action='samples.update' AND detail->>'source'='excel_import'`);
      assert.equal(excelAudit.rowCount, 1);
      assert.equal(excelAudit.rows[0].detail.jobId, jobId);
      assert.deepEqual(excelAudit.rows[0].detail.fields, ['name']);

      const tamperedBytes = await edited((sheet) => {
        sheet.getCell('A2').value = 'TAMPERED';
      });
      const tamperedRows = await rows(tamperedBytes);
      assert.ok(tamperedRows[0].errors.includes('READONLY_COLUMN_TAMPERED'));
      const tamperedJob = randomUUID();
      await act('system-bootstrap', 'excel.previewImport', {
        jobId: tamperedJob,
        fileHash: hash(tamperedBytes),
        receiptFileId: 'test/tampered.xlsx',
        rows: tamperedRows,
      });
      await assert.rejects(
        act('system-bootstrap', 'excel.commitImport', { jobId: tamperedJob, commitMode: 'atomic' }),
        /INVALID_ROWS/,
      );
      const partial = await act('system-bootstrap', 'excel.commitImport', {
        jobId: tamperedJob,
        commitMode: 'partial',
      });
      assert.equal(partial.committed, 0);

      await pool.query(`INSERT INTO senche.biz_supplier(id,name) VALUES ('supplier-two','第二供应商');
        INSERT INTO senche.biz_sample(id,code,name,status,owner_id,category_id,supplier_id,supplier)
          VALUES ('other','S2','另一样品','stored','system-bootstrap','cat','supplier-two','第二供应商')`);
      const multiJob = randomUUID();
      const multiRows = [
        {
          rowNumber: 2,
          sampleId: 'sample',
          sampleCode: 'S1',
          expectedVersion: 2,
          payload: { supplier_id: 'supplier' },
          errors: [],
          status: 'valid',
          field_diffs: [],
        },
        {
          rowNumber: 3,
          sampleId: 'other',
          sampleCode: 'S2',
          expectedVersion: 1,
          payload: { name: '仅改名称' },
          errors: [],
          status: 'valid',
          field_diffs: [],
        },
      ];
      await act('system-bootstrap', 'excel.previewImport', {
        jobId: multiJob,
        fileHash: 'a'.repeat(64),
        receiptFileId: 'test/multi.xlsx',
        rows: multiRows,
      });
      await act('system-bootstrap', 'excel.commitImport', {
        jobId: multiJob,
        commitMode: 'atomic',
      });
      assert.deepEqual(
        (await pool.query("SELECT supplier_id,supplier FROM senche.biz_sample WHERE id='other'"))
          .rows[0],
        {
          supplier_id: 'supplier-two',
          supplier: '第二供应商',
        },
      );

      const ledger = await act('system-bootstrap', 'excel.ledger', {
        sampleIds: ['sample'],
        limit: 10,
      });
      assert.equal(ledger.rows[0].originalSubmitter, '');
      assert.equal(ledger.rows[0].currentOwner, '初始管理员');
      assert.equal(ledger.rows[0].inboundOperator, '初始管理员');
      await pool.query(`INSERT INTO senche.sys_user(id,name,status) VALUES ('blind','盲审员','active');
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('blind-role','blind','super_admin');
      INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
        VALUES ('instance','sample','standard-sample-v1/1','active','{"activeNodes":["N6B_PRICING_BOM"]}',true,'N6B_PRICING_BOM');
      INSERT INTO senche.wf_task(id,instance_id,node_id,status,assignee_user_id)
        VALUES ('task','instance','N6B_PRICING_BOM','active','blind')`);
      const blindContext = await act('blind', 'excel.templateContext', { sampleIds: ['sample'] });
      assert.equal(blindContext.rows[0].values.supplier_id, null);
      assert.equal(blindContext.rows[0].values.buyer_quoted_price, null);
      assert.equal(blindContext.rows[0].editableKeys.includes('supplier_id'), false);
      assert.equal(blindContext.rows[0].visibleKeys.includes('buyer_quoted_price'), false);
      assert.deepEqual(blindContext.choices.supplier_id, []);
      const blindLedger = await act('blind', 'excel.ledger', { sampleIds: ['sample'], limit: 10 });
      assert.equal(blindLedger.rows[0].originalSubmitter, '');
      assert.equal(blindLedger.rows[0].currentOwner, '');
      assert.equal(blindLedger.rows[0].supplier, '');
      assert.equal(blindLedger.rows[0].referencePrice, null);
      await assert.rejects(act('blind', 'excel.ledger', { supplierId: 'supplier' }), /FORBIDDEN/);
      await assert.rejects(
        act('blind', 'excel.ledger', { ownerId: 'system-bootstrap' }),
        /FORBIDDEN/,
      );
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + database);
      await control.end();
    }
  },
);
