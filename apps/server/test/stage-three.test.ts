import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createPool } from '@senche/warehouse/postgres/database';
import { migrate } from '@senche/warehouse/postgres/migrate';

test(
  'sample edits, sealing, manual verification, QR, ledger and audit share one projection',
  {
    skip: !process.env.PG_TEST_URL,
  },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: url.href });
    const database = 'stage_three_' + randomBytes(8).toString('hex');
    await control.query('CREATE DATABASE ' + database);
    url.pathname = '/' + database;
    const pool = createPool({ DATABASE_URL: url.href });
    const workspace = '65bfcd63b4754c74';
    const reads = new Set([
      'samples.detail',
      'qrcode.resolve',
      'audit.list',
      'audit.export',
      'excel.ledger',
      'operations.result',
    ]);
    async function act(
      actor: string,
      operation: string,
      input: Record<string, unknown>,
      key: string = randomUUID(),
    ) {
      try {
        const read = reads.has(operation);
        const result = await pool.query(
          'SELECT senche.stage_material_v1($1,$2,$3,$4,$5,$6,$7) AS result',
          [
            workspace,
            actor,
            actor === 'stranger' ? 'miniprogram' : 'web',
            operation,
            input,
            read ? null : key,
            read ? null : createHash('sha256').update(JSON.stringify(input)).digest('hex'),
          ],
        );
        return result.rows[0].result;
      } catch (error) {
        if (error instanceof Error) error.message = operation + ': ' + error.message;
        throw error;
      }
    }
    async function version(id: string) {
      return (await pool.query('SELECT version FROM senche.biz_sample WHERE id=$1', [id])).rows[0]
        .version as number;
    }
    try {
      await migrate(pool);
      await pool.query(`INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('${workspace}');
      UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.sys_user(id,name,status,dept_id) VALUES
        ('operator','仓管','active','root'),('stranger','外部买手','active','root');
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES
        ('operator-role','operator','warehouse_operator'),('stranger-role','stranger','internal_buyer');
      INSERT INTO senche.biz_category(id,name,is_food,code_prefix) VALUES ('cat','食品',true,'FO');
      INSERT INTO senche.biz_supplier(id,name) VALUES ('supplier','供应商');
      INSERT INTO senche.biz_shelf(id,code,name,warehouse_id) VALUES
        ('shelf-a','A','A-01','${workspace}'),('shelf-b','B','B-02','${workspace}');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,category_id,supplier_id,extra_data)
        VALUES ('sample','S1','原名称','pending','operator','cat','supplier','{"submitterId":"operator"}')`);

      const first = await act(
        'operator',
        'samples.update',
        {
          id: 'sample',
          version: 1,
          name: '新名称',
          shelfId: 'shelf-b',
          parameters: '参数',
          notes: '备注',
          tags: ['重点'],
          supplierId: 'supplier',
          categoryId: 'cat',
          quantity: 3,
          referencePrice: 12.5,
          productImages: [],
          qualifications: [],
          factoryEndorsement: '工厂背书',
          capacity: '每日 100 件',
        },
        'update-sample',
      );
      assert.equal(first.shelfId, 'shelf-b');
      assert.equal(first.version, 2);
      const operationResult = await act('operator', 'operations.result', { key: 'update-sample' });
      assert.equal(operationResult.status, 'found');
      assert.equal(operationResult.result.id, 'sample');
      assert.equal(operationResult.canOpen, true);
      assert.equal(
        (await act('operator', 'operations.result', { key: 'missing' })).status,
        'absent',
      );
      const edited = await act('operator', 'samples.detail', { id: 'sample' });
      assert.equal(edited.ownerName, '仓管');
      assert.equal(edited.submitterName, '仓管');
      assert.equal(edited.material.quantity, 3);
      assert.equal(edited.material.referencePrice, 12.5);
      assert.equal(edited.material.factoryEndorsement, '工厂背书');
      await assert.rejects(
        act('operator', 'samples.update', { id: 'sample', version: 2, verified: true }),
        /INVALID_ARGUMENT/,
      );
      const sealed = await act('operator', 'samples.update', {
        id: 'sample',
        version: 2,
        status: 'sealed',
      });
      assert.equal(sealed.status, 'sealed');
      await assert.rejects(
        act('stranger', 'samples.update', { id: 'sample', version: 3, name: '越权' }),
        /FORBIDDEN/,
      );
      await assert.rejects(
        act('stranger', 'qrcode.resolve', { code: 'S1', mode: 'normal' }),
        /FORBIDDEN/,
      );
      await pool.query(`INSERT INTO senche.biz_sample(id,code,name,status,owner_id,category_id,extra_data)
        VALUES ('buyer-sample','B1','买手样品','pending','stranger','cat','{"submitterId":"stranger"}')`);
      await assert.rejects(
        act('stranger', 'samples.update', { id: 'buyer-sample', version: 1, shelfId: 'shelf-a' }),
        /FORBIDDEN/,
      );
      await assert.rejects(
        act('stranger', 'samples.update', { id: 'buyer-sample', version: 1, status: 'sealed' }),
        /FORBIDDEN/,
      );
      await act(
        'stranger',
        'samples.update',
        { id: 'buyer-sample', version: 1, name: '买手可编辑' },
        'buyer-edit',
      );
      await pool.query("DELETE FROM senche.sys_user_role WHERE user_id='stranger'");
      const revokedResult = await act('stranger', 'operations.result', { key: 'buyer-edit' });
      assert.equal(revokedResult.status, 'found');
      assert.equal(revokedResult.canOpen, false);
      await pool.query(
        "INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('stranger-role-restored','stranger','internal_buyer')",
      );
      await pool.query(`INSERT INTO senche.sys_dept(id,name,parent_id) VALUES ('outside','其他部门','root');
        INSERT INTO senche.sys_user(id,name,status,dept_id) VALUES ('outside-owner','外部负责人','active','outside'),('mixed','混合权限','active','root');
        INSERT INTO senche.sys_role(id,name,data_scope) VALUES ('dept_operator','部门仓管','DEPT');
        INSERT INTO senche.sys_role_menu(id,role_id,menu_id)
          SELECT 'dept_operator/'||id,'dept_operator',id FROM senche.sys_menu
          WHERE id IN ('sample:list:view','sample:record:update','sample:verify','inbound:receive','inbound:confirm');
        INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES
          ('mixed-dept','mixed','dept_operator'),('mixed-reader','mixed','warehouse_sample_reader');
        INSERT INTO senche.biz_sample(id,code,name,status,owner_id,category_id)
          VALUES ('outside-sample','OUT','部门外样品','pending','outside-owner','cat')`);
      const outside = await act('mixed', 'qrcode.resolve', { code: 'OUT', mode: 'normal' });
      assert.deepEqual(outside.allowedActions, []);

      await pool.query(`INSERT INTO senche.biz_receipt_batch(id,sample_id,quantity,state,received_by,confirmed_by,confirmed_at,original_shelf_id)
      VALUES ('receipt','sample',1,'confirmed','operator','operator',now(),'shelf-b')`);
      const stored = await act('operator', 'samples.update', {
        id: 'sample',
        version: 3,
        status: 'stored',
      });
      assert.equal(stored.status, 'stored');
      const before = await act('operator', 'qrcode.resolve', { code: 'S1', mode: 'normal' });
      assert.deepEqual(before.allowedActions, ['edit', 'receive', 'verify']);
      assert.equal(before.sample.reconciliation, undefined);
      const verified = await act('operator', 'samples.update', {
        id: 'sample',
        version: 4,
        verified: true,
      });
      assert.equal(verified.verified, true);
      assert.equal(verified.verifiedBy, 'operator');
      assert.deepEqual(verified.tags, ['重点', '已核实']);
      await assert.rejects(
        act('operator', 'samples.update', { id: 'sample', version: 5, tags: ['重点'] }),
        /INVALID_ARGUMENT/,
      );
      const after = await act('operator', 'qrcode.resolve', { code: 'S1', mode: 'normal' });
      assert.deepEqual(after.allowedActions, ['edit', 'receive']);
      assert.equal(after.sample.verified, true);

      await pool.query(`INSERT INTO senche.biz_sample(id,code,name,status,owner_id,category_id)
      VALUES ('second','S2','第二件','pending','operator','cat');
      INSERT INTO senche.biz_receipt_batch(id,sample_id,quantity,state,received_by,original_shelf_id)
      VALUES ('second-receipt','second',1,'pending','operator','shelf-a')`);
      const receivable = await act('operator', 'qrcode.resolve', { code: 'S2', mode: 'normal' });
      assert.deepEqual(receivable.allowedActions, ['edit', 'receive', 'confirm']);
      await pool.query(
        "UPDATE senche.biz_receipt_batch SET state='confirmed',confirmed_by='operator',confirmed_at=now() WHERE id='second-receipt'",
      );
      const triggered = await act('operator', 'samples.detail', { id: 'second' });
      assert.equal(triggered.status, 'stored');
      assert.equal(triggered.shelfId, 'shelf-a');
      assert.equal(triggered.version, 2);

      const ledger = await act('system-bootstrap', 'excel.ledger', {
        sampleIds: ['sample'],
        limit: 10,
      });
      assert.equal(ledger.rows[0].shelf, 'B-02');
      assert.equal(ledger.rows[0].verificationTag, '已核实');
      assert.equal(ledger.rows[0].verifiedBy, '仓管');
      assert.equal(ledger.rows[0].stockedQuantity, undefined);
      const audits = await act('system-bootstrap', 'audit.list', {
        action: 'samples.update',
        objectId: 'sample',
        page: 1,
        pageSize: 20,
      });
      assert.equal(audits.rows.length, 4);
      assert.ok(
        audits.rows.some((row: { detail: { fields: string[] } }) =>
          row.detail.fields.includes('shelfId'),
        ),
      );
      assert.ok(
        audits.rows.some((row: { detail: { fields: string[] } }) =>
          row.detail.fields.includes('verified'),
        ),
      );
      const exported = await act('system-bootstrap', 'audit.export', {
        objectId: 'sample',
        limit: 10,
      });
      assert.equal(exported.rows.length, 4);
      await assert.rejects(act('operator', 'audit.list', {}), /FORBIDDEN/);
      assert.equal(await version('sample'), 5);
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + database);
      await control.end();
    }
  },
);
