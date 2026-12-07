import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.mts';
import { dispatchFlowInsight } from '../cloudfunctions/sencheWarehouse/postgres/flow-insights.mts';
import {
  pricingCategoryRouter,
  standardJoinReady,
  standardPricing,
} from '../cloudfunctions/sencheWarehouse/postgres/flow-preset.mts';

test('business gate waits for submitted BOM, QC, design and complete selected-route price', () => {
  const nodes = ['N6B_PRICING_BOM', 'N6C_QC_AUDIT', 'N6D_DESIGN'];
  const values = {
    qc_passed: 'yes',
    design_confirmed: 'yes',
    picked_fulfilment: 'direct',
    direct_carrier: 'jd',
    buyer_quoted_price: 6,
    buyer_bom_quote: 5,
    pricing_guidance_price: 4,
    courier_material_fee: 0.5,
    direct_jd_avg_freight: 1.25,
  };
  assert.equal(standardPricing(values).final_price, 5.75);
  assert.ok(standardJoinReady(nodes, values));
  assert.ok(!standardJoinReady(nodes.slice(1), values));
  assert.ok(!standardJoinReady(nodes, { ...values, picked_fulfilment: 'destination' }));
  assert.equal(pricingCategoryRouter('custom', ['食品', '罐头']), 'pricing_food');
  assert.equal(pricingCategoryRouter('custom', ['非食品']), 'pricing_nonfood');
});
test(
  'native PG standard flows, QR modes, first receipt history, scopes and four Excel presets',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const uri = new URL(process.env.PG_TEST_URL!),
      name = 'preset_' + randomBytes(8).toString('hex'),
      admin = createPool({ DATABASE_URL: uri.href });
    await admin.query('CREATE DATABASE ' + name);
    uri.pathname = '/' + name;
    const db = createPool({ DATABASE_URL: uri.href });
    const actor = { userId: 'system-bootstrap', clientScope: 'web' as const };
    const query = (sql: string, args: unknown[] = []) => transaction(db, (tx) => tx.query(sql, args));
    const run = (action: string, args: Record<string, unknown>, userId = actor.userId) =>
      transaction(db, (tx) => dispatchFlowInsight(tx, { ...actor, userId }, action, args));
    try {
      await migrate(db);
      assert.equal(
        (
          await query(
            'SELECT count(*)::int AS n FROM biz_excel_template WHERE enabled AND template_code IS NOT NULL',
          )
        ).rows[0].n,
        4,
      );
      await query("UPDATE sys_user SET status='active' WHERE id='system-bootstrap'");
      await query("INSERT INTO sys_user(id,name,status) VALUES ('clerk','测试员','active')");
      await query("INSERT INTO sys_user_role(id,user_id,role_id) VALUES ('clerk-hr','clerk','hr_reporting')");
      await query(
        `INSERT INTO biz_sample(id,code,owner_id,status,name,extra_data) VALUES ('sample','P-A','system-bootstrap','stage','食品','{"buyer_channel":"labor","buyer_phone":"private","product_parameters":"规格"}')`,
      );
      await query(
        `INSERT INTO wf_instance(id,sample_id,definition_version_id,status,state,configured_flow) VALUES ('i','sample','standard-sample-v1/1','active','{"activeNodes":["N2_WAREHOUSE_IN"],"completedNodes":["N1_SUBMIT"]}',true)`,
      );
      const opaque = 'a'.repeat(32);
      await query(
        `INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES ('["root","sampleQrTokens"]','/sample',to_jsonb($1::text))`,
        [opaque],
      );
      assert.deepEqual(await run('qrcode.resolve', { code: 'SENCHE:SQ1:' + opaque }), {
        available: false,
        message: '未完成初审，暂不展示产品信息',
      });
      const card = await run('qrcode.resolve', { code: 'P-A', mode: 'presentation' });
      assert.equal(card.available, true);
      assert.ok(!JSON.stringify(card).includes('private'));
      await assert.rejects(run('qrcode.resolve', { code: 'P-A', mode: 'presentation' }, 'clerk'), {
        status: 403,
      });
      await query(
        `UPDATE wf_instance SET state='{"completedNodes":["N3_SAMPLE_AUDIT","N4_PRE_PRICING","N5_SELECTED_CONFIRM"]}' WHERE id='i'`,
      );
      assert.equal((await run('qrcode.resolve', { code: 'P-A' })).available, true);
      await query(
        "INSERT INTO wf_task(id,instance_id,node_id,status) VALUES('t','i','N2_WAREHOUSE_IN','completed')",
      );
      for (const [id, time] of [
        ['s1', '2026-11-30T16:00:00Z'],
        ['s2', '2027-01-02T00:00:00Z'],
      ])
        await query(
          `INSERT INTO wf_form_submission(id,task_id,form_version_id,actor_id,values_json,field_diffs,action_type,created_at) VALUES ($1,'t','standard-sample-form/1','system-bootstrap','{}','[]','submit',$2)`,
          [id, time],
        );
      await query("UPDATE biz_sample SET owner_id='clerk',extra_data='{}' WHERE id='sample'");
      const hr = await run('stats.hrMonthlyInbound', { month: '2026-12' }, 'clerk');
      assert.equal(hr.rows?.length, 1);
      assert.equal(hr.rows?.[0].buyer_id, 'system-bootstrap');
      assert.equal(hr.rows?.[0].inbound_count, 1);
      assert.deepEqual((await run('stats.hrMonthlyInbound', { month: '2026-11' })).rows, []);
      const dash = await run('stats.execDashboard', {});
      assert.equal(dash.categories?.[0].selected_count, 1);
      assert.equal(dash.resource_pool?.length, 1);
      await assert.rejects(run('stats.execDashboard', {}, 'clerk'), { status: 403 });
    } finally {
      await db.end();
      await admin.query('DROP DATABASE ' + name);
      await admin.end();
    }
  },
);
