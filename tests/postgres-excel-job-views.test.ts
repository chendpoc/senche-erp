import { createTestSample } from './helpers/postgres.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.ts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.ts';
import { dispatchExcel } from '../cloudfunctions/sencheWarehouse/postgres/excel-service.ts';
const Excel = createRequire(import.meta.url)('../tools/node_modules/exceljs');
test(
  'historical XLSX permissions follow the reviewer’s current blind task, including after template changes',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!),
      control = createPool({ DATABASE_URL: url.href }),
      db = 'excel_history_' + randomBytes(5).toString('hex');
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href }),
      userId = 'system-bootstrap',
      files = new Map<string, Buffer>();
    const storage = {
      workspaceId: 'fixture',
      secret: 'fixture-secret'.repeat(3),
      upload: async (path: string, body: Buffer) => {
        files.set(path, body);
        return path;
      },
      url: async (path: string) => path,
    };
    const view = async () => {
      const result = (await transaction(pool, (tx) =>
        dispatchExcel(tx, { userId, clientScope: 'web' }, 'excel.getJob', { jobId: 'job' }, storage),
      )) as { receiptUrl: string; rows: unknown[] };
      const book = new Excel.Workbook();
      await book.xlsx.load(files.get(result.receiptUrl));
      return JSON.stringify({ rows: result.rows, sheet: book.worksheets[0].getSheetValues() });
    };
    try {
      await migrate(pool);
      await transaction(pool, async (tx) => {
        await tx.query("UPDATE sys_user SET status='active' WHERE id=$1", [userId]);
        await createTestSample(tx, { id: 's', code: 'S1', name: 'product', status: 'N1_SUBMIT', ownerId: userId });
        await tx.query(
          "INSERT INTO wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key) VALUES('i','s','standard-sample-v1/1','active','{}',true,'N1_SUBMIT')",
        );
        await tx.query(
          "INSERT INTO wf_task(id,instance_id,node_id,assignee_user_id,status) VALUES('t','i','N1_SUBMIT',$1,'active')",
          [userId],
        );
        await tx.query(
          `INSERT INTO biz_excel_import_job(id,template_id,actor_id,file_id,status,template_version,node_key,summary,template_snapshot) SELECT 'job',t.id,$1,'fixture','committed',t.version,'N1_SUBMIT','{}',to_jsonb(t) FROM biz_excel_template t WHERE id='buyer_initial_list'`,
          [userId],
        );
        const row = {
          rowNumber: 2,
          sampleId: 's',
          sampleCode: null,
          expectedVersion: 1,
          payload: {},
          sourceValues: { name: 'Visible product', owner_name: 'Private buyer' },
          field_diffs: [{ field_key: 'owner_name', old_value: null, new_value: 'Private buyer' }],
          status: 'committed',
          errors: [],
          warnings: [],
        };
        await tx.query(
          "INSERT INTO biz_excel_import_row_log(id,job_id,row_number,status,detail) VALUES('log','job',2,'committed',$1)",
          [JSON.stringify(row)],
        );
      });
      assert.match(await view(), /Private buyer/);
      await transaction(pool, async (tx) => {
        await tx.query(
          "UPDATE biz_excel_template SET version=version+1,enabled=false WHERE id='buyer_initial_list'",
        );
        await tx.query("UPDATE wf_task SET status='completed' WHERE id='t'");
        await tx.query(
          "INSERT INTO wf_task(id,instance_id,node_id,assignee_user_id,status) VALUES('review','i','N6B_PRICING_BOM',$1,'active')",
          [userId],
        );
        await tx.query("UPDATE wf_instance SET current_node_key='N6B_PRICING_BOM' WHERE id='i'");
      });
      const text = await view();
      assert.doesNotMatch(text, /Private buyer|owner_name/);
      assert.match(text, /Visible product/);
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + db );
      await control.end();
    }
  },
);
