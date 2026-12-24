import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';

test('independent dossier without task', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (db) => {
    await migrate(db);
    await db.query(`INSERT INTO senche.biz_sample(id,code,name,status) VALUES('d1','D01','样品','draft');
    UPDATE senche.biz_sample SET extra_data='{"remarks":"收样记录","product_images":["cover","other"],"factory_endorsement":"认证","factory_capacity":"每日100件"}' WHERE id='d1';
    INSERT INTO senche.preparation_form(sample_id,kind,revision,content,actor_id) VALUES
      ('d1','bom',1,'旧说明','system-bootstrap'),('d1','bom',2,'新说明','system-bootstrap');
    SELECT senche.dossier_seed();SELECT senche.dossier_seed()`);
    await db.query(`UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
    INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('admin','system-bootstrap','warehouse_manager') ON CONFLICT DO NOTHING;
    UPDATE senche.dossier_state SET enabled=true;SELECT set_config('senche.client_scope','web',false)`);
    const call = async (op: string, extra: object = {}, key = 'key-' + op, id = 'd1') =>
      (
        await db.query(
          "SELECT senche.dossier_run('system-bootstrap',ARRAY['warehouse_manager'],$1,$2,$3) AS data",
          [id, { op, template: 1, version: 1, ...extra }, key],
        )
      ).rows[0].data;
    assert.equal((await call('detail')).revision, 1);
    const seeded = (await call('detail')).values;
    assert.equal(seeded.memo, '收样记录');
    assert.equal(seeded.picture,'cover');
    assert.equal(seeded.endorsement,'认证');
    assert.equal(seeded.capacity,'每日100件');
    const library = await call('list', { view: 'library' });
    assert.equal(library.labels.d1.stock, 0);
    assert.equal(library.labels.d1.received, 0);
    assert.equal(library.labels.d1.values, undefined);
    assert.equal((await call('detail')).values.price_note, '新说明');
    for (const op of ['qa', 'bid', 'decision', 'add', 'clear', 'publish']) {
      await assert.rejects(
        db.query("SELECT senche.dossier_run('system-bootstrap',ARRAY['external_buyer'],'d1',$1,$2)", [
          { op, value: '通过' },
          'denied-' + op,
        ]),
        /FORBIDDEN/,
      );
    }
    await call('decision', { value: '留样', revision: 1 });
    await call('decision', { value: '留样', revision: 1 });
    await assert.rejects(call('decision', { value: '定品', revision: 1 }), /IDEMPOTENCY_CONFLICT/);
    await call('rejoin', { revision: 2 });
    await call('note', { value: '试饮', revision: 3 });
    assert.equal((await call('list', { roster: 'false' })).total, 1);
    await call('decision', { value: '定品', revision: 4 }, 'later');
    assert.equal((await call('list', { roster: 'true' })).total, 1);
    const query = async (stageLabel: string) =>
      (await db.query("select senche.stage_sample_list_v1('system-bootstrap','samples.list',$1) data", [
        { stageLabel },
      ])).rows[0].data.rows;
    assert.ok((await query('定品'))[0].dossierTags.includes('已评审'));
    assert.deepEqual(await query('淘汰'), []);
    const filtered = await call('list', { q: '无匹配' });
    assert.equal(filtered.total, 0);
    assert.equal(filtered.rosterTotal, 1);
    assert.equal((await call('list', { view: 'mode' })).admin, true);
    await assert.rejects(call('clear', { revision: 1 }, 'clear', '_'), /VERSION_CONFLICT/);
    await call('clear', { revision: 2 }, 'clear', '_');
    await assert.rejects(
      call('save', { revision: 6, group: 'basic', changes: { decision: '淘汰' } }),
      /FORBIDDEN/,
    );
    await call('save', { revision: 6, group: 'basic', changes: { product_parameters: '300ml' } });
    const detail = await call('detail');
    assert.equal(detail.decisions.decision, '定品');
    assert.equal(detail.values.product_parameters, '300ml');
    for (const op of ['config','publish']) {
      await assert.rejects(call(op, {}, op, '_'), /FORBIDDEN/);
    }
    assert.deepEqual([...new Set(detail.fields.map((f: { group: string }) => f.group))],
      ['basic','qualification','pricing','quality','factory','product','logistics','order']);
    const basic = { revision: detail.revision, version: detail.version, group: 'basic' };
    await assert.rejects(call('save', { ...basic, changes: { custom_color: '绿' } }, 'custom'), /FORBIDDEN/);
    await assert.rejects(call('save', { ...basic, template: 2, changes: {} }, 'stale'), /VERSION_CONFLICT/);
    await db.query("insert into senche.biz_category(id,name,is_food) values('food-test','走查乳品',true),('other-test','日用',false)");
    await call('category', { ...basic, value: 'food-test', policy: 'keep' }, 'food');
    const food = await call('detail');
    assert.equal(food.categoryName, '走查乳品');
    const upgrade = readFileSync(new URL('../packages/database/src/sql/112_sample_walkthrough.sql', import.meta.url), 'utf8');
    const tx = await db.connect();
    try {
      await tx.query(`BEGIN;
        CREATE OR REPLACE FUNCTION senche.dossier_family(cid text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'other'::text $$;
        UPDATE senche.dossier_record SET vals=vals||'{"other_bom_file":"legacy.xlsx"}' WHERE sid='d1'`);
      await assert.rejects(tx.query(upgrade), /BOM_CATEGORY_REVIEW_REQUIRED/);
    } finally {
      await tx.query('ROLLBACK');
      tx.release();
    }
    assert.equal((await call('list', { categoryId: 'food-test' })).total, 1);
    assert.equal((await call('list', { categoryId: 'other-test' })).total, 0);
    await call('save', { revision: food.revision, version: food.version, group:'basic', changes: {shelf_life_days:'90'} }, 'days');
    const saved = await call('detail');
    const switchTo = { value: 'other-test', version: saved.version, revision: saved.revision };
    assert.equal((await call('preview', switchTo)).affected[0].key, 'shelf_life_days');
    await call('category', { ...switchTo, policy: 'clear' });
    assert.equal(
      (await db.query("select vals->>'shelf_life_days' val from senche.dossier_record where sid='d1'")).rows[0]
        .val,
      null,
    );
    assert.equal(
      (
        await db.query(
          "select before_data#>>'{vals,shelf_life_days}' val from senche.dossier_event where request_key='key-category'",
        )
      ).rows[0].val,
      '90',
    );
    assert.equal((await db.query('select * from senche.dossier_record')).rowCount, 1);
    await db.query(`INSERT INTO senche.biz_material_upload(id,actor_id,object_key,mime,bytes,sample_id,status,original_name)
      VALUES('bom','system-bootstrap','sample/bom.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',100,'d1','ready','报价.xlsx');
      UPDATE senche.dossier_record SET vals=vals||'{"other_bom_file":"sample/bom.xlsx"}' WHERE sid='d1'`);
    const workbooks = (family: string) => call('list', { view: 'bom', family }, 'list-bom', '_');
    assert.equal((await workbooks('other')).rows[0].filename, '报价.xlsx');
    assert.equal((await workbooks('food')).total, 0);
    // Pool clients are discarded after a rejected query. Bind scope to each export.
    const archive = async (filters: object = {}, client = 'web') =>
      (await db.query(`WITH scope AS MATERIALIZED (SELECT set_config('senche.client_scope',$1,true))
        SELECT senche.dossier_run('system-bootstrap',ARRAY['warehouse_manager'],'_',$2,NULL) AS data FROM scope`,
        [client, { op: 'list', view: 'export', ...filters }])).rows[0].data;
    await assert.rejects(archive(), /FORBIDDEN/);
    await db.query(`UPDATE senche.sys_user SET service_fields='{"attributes":{"sampleExport":true}}' WHERE id='system-bootstrap'`);
    const entry = (await archive({sampleIds:['d1']})).rows[0];
    assert.equal(entry.files.other_bom_file.name, '报价.xlsx');
    assert.equal(entry.values.product_parameters, '300ml');
    assert.equal(entry.category, '日用');
    assert.equal(entry.history, undefined);
    await assert.rejects(archive({}, 'miniprogram'), /FORBIDDEN/);
    assert.equal((await archive({q:'没有此样品'})).total, 0);
    await assert.rejects(archive({sampleIds:['missing']}), /FORBIDDEN/);
    await db.query(`UPDATE senche.biz_sample SET owner_id='system-bootstrap' WHERE id='d1';
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES('qc','system-bootstrap','quality_control')`);
    assert.equal((await workbooks('other')).total, 0);
    await assert.rejects(archive(), /FORBIDDEN/);
    assert.deepEqual(await query('定品'), []);
    assert.equal((await call('list', { ownerId: 'system-bootstrap' })).total, 0);
    for (const op of ['list', 'detail']) {
      const result = await call(op);
      const visible = op === 'list' ? result.rows[0] : result;
      assert.equal(visible.owner, null);
      assert.deepEqual(visible.decisions, {});
      assert.equal(visible.admin, false);
      if (op === 'detail') {
        assert.deepEqual(visible.history, []);
        assert.equal(visible.values.price_note, undefined);
      }
    }
  });
});

test(
  'cutover refuses field collisions and preserves independent risk notes without deciding risk',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const script = readFileSync(new URL('../scripts/activate-dossier.sql', import.meta.url), 'utf8');
    await withIsolatedPg(async (db) => {
      await migrate(db);
      const tx = await db.connect();
      try {
        await tx.query(`INSERT INTO senche.biz_sample(id,code,name,status) VALUES ('s','S','旧档','draft');
        UPDATE senche.biz_sample SET extra_data='{"custom_legacy_risk":"已填资料"}' WHERE id='s';
        INSERT INTO senche.preparation_form(sample_id,kind,revision,content,actor_id)
        VALUES('s','risk',1,'风险记录','system-bootstrap')`);
        await assert.rejects(tx.query(script), /Resolve legacy form mappings/);
        await tx.query('ROLLBACK');
        assert.equal((await tx.query('SELECT enabled FROM senche.dossier_state')).rows[0].enabled, false);
        assert.equal((await tx.query('SELECT * FROM senche.dossier_record')).rowCount, 0);
        await tx.query("UPDATE senche.biz_sample SET extra_data='{}' WHERE id='s'");
        await tx.query(script);
        assert.equal((await tx.query('SELECT enabled FROM senche.dossier_state')).rows[0].enabled, true);
        assert.equal(
          (await tx.query("SELECT vals->>'custom_legacy_risk' note FROM senche.dossier_record WHERE NOT vals?'supplier_risk_free' AND decisions='{}'")).rows[0].note,
          '风险记录',
        );
        const revert = readFileSync(new URL('../scripts/revert-dossier-before-write.sql',import.meta.url),'utf8');
        await tx.query(revert);
        assert.equal((await tx.query('SELECT enabled FROM senche.dossier_state')).rows[0].enabled, false);
        await tx.query(script);
        await tx.query("UPDATE senche.biz_sample SET name='切换后更新' WHERE id='s'");
        await assert.rejects(tx.query(revert), /Writes detected/);
        await tx.query('ROLLBACK');
        assert.equal((await tx.query('SELECT enabled FROM senche.dossier_state')).rows[0].enabled, true);
        assert.equal((await tx.query("SELECT name FROM senche.biz_sample WHERE id='s'")).rows[0].name,'切换后更新');
      } finally {
        tx.release();
      }
    });
  },
);

test('paged lists preserve snapshot order, roster totals, permissions and library labels', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async db => {
    await migrate(db);
    await db.query(`
      UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.sys_user(id,name,dept_id,status) VALUES ('buyer','买手','root','active');
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('buyer-role','buyer','internal_buyer');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,extra_data,updated_at)
        SELECT 's'||n,'C'||n,'样品'||n,'draft',CASE WHEN n=1 THEN 'buyer' ELSE 'system-bootstrap' END,
          CASE WHEN n=2 THEN '{"submitterId":"buyer","product_images":["cover","private"],"remarks":"secret"}' ELSE '{}' END::jsonb,now()
        FROM generate_series(1,35) n;
      INSERT INTO senche.dossier_record(sid,round_id,completed)
        VALUES ('s1',gen_random_uuid(),true),('s9',gen_random_uuid(),false);
      UPDATE senche.dossier_state SET enabled=true;
      SELECT set_config('senche.client_scope','miniprogram',false)`);
    const list = async (options: object, user = 'system-bootstrap') => (await db.query(
      "SELECT senche.dossier_run($1,$2,'_',$3,NULL) data",
      [user, [user === 'buyer' ? 'internal_buyer' : 'super_admin'], { op: 'list', ...options }],
    )).rows[0].data;
    const full = await list({ view: 'library' });
    for (const page of [1, 2, 3, 4]) {
      const part = await list({ view: 'libraryPage', page });
      const expected = (await db.query(
        "SELECT senche.stage_sample_list_v1('system-bootstrap','samples.list',$1) data", [{ page, pageSize: 12 }],
      )).rows[0].data;
      assert.equal(part.total, 35);
      assert.deepEqual(part.rows, expected.rows.map(row => {
        const label = full.labels[row.id];
        return {
          id: row.id, name: row.name, code: row.productCode || row.code, inventoryStatus: row.inventoryStatus,
          missing: label.missing, stock: label.stock, pendingMeeting: label.listed && !label.done,
          ...(row.id === 's2' ? { submitterName: '买手', cover: 'cover' } : {}),
        };
      }));
    }
    const search = (options: object) => list({ view: 'libraryPage', ...options });
    assert.equal((await search({ q: '样品35', status: 'not_stocked', stage: '未实收' })).rows[0].id, 's35');
    assert.equal((await search({ q: '样品35', status: 'stored' })).total, 0);
    assert.equal((await search({ categories: ['unknown'] })).total, 0);
    assert.equal((await search({ q: '买手' })).total, 1);
    assert.equal((await search({ stage: '已评审' })).rows[0].id, 's1');
    assert.equal((await search({ stage: '待评审' })).rows[0].id, 's9');
    assert.equal((await search({ stage: '资料待补充' })).total,
      Object.keys(full.labels).filter(id => full.labels[id].missing > 0).length);
    assert.equal((await list({ view: 'libraryPage', relation: 1 }, 'buyer')).rows[0].id, 's2');
    const own = await list({ view: 'libraryPage' }, 'buyer');
    assert.deepEqual(own.rows.map(row => row.id), ['s1', 's2']);
    assert.equal(own.total, 2);
    assert.equal(own.rows[0].ownerName, '买手');
    assert.equal(own.rows[1].cover, 'cover');
    for (const row of own.rows) for (const key of ['stock', 'decision', 'pendingMeeting', 'submitterName'])
      assert.ok(!(key in row));
    await db.query("INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('blind','system-bootstrap','pricing_food')");
    const blind = await list({ view: 'libraryPage' });
    assert.equal((await search({ q: '买手' })).total, 0);
    assert.equal((await search({ stage: '待评审' })).total, 0);
    assert.ok(blind.rows.some(row => row.id === 's2'));
    for (const row of blind.rows) for (const key of ['cover', 'ownerName', 'submitterName', 'decision', 'pendingMeeting'])
      assert.ok(!(key in row));
    await db.query("DELETE FROM senche.sys_user_role WHERE id='blind'");
    await db.query("SELECT set_config('senche.client_scope','web',false)");
    await assert.rejects(list({ view: 'libraryPage' }), /FORBIDDEN/);
    for (const page of [1, 2]) {
      const standard = await list({ page, decisions: { qa: '', bid: '', decision: '' } });
      assert.equal(standard.listed, 2);
      assert.equal(standard.finished, 1);
      assert.deepEqual(standard, await list({ page, q: '样品' }));
    }
    assert.equal((await list({ roster: 'true' })).total, 1);
    // Fail even if a future implementation builds details and then strips them before returning.
    await db.query(`
      SET search_path=senche,pg_catalog,pg_temp;
      SELECT set_config('senche.client_scope','miniprogram',false);
      CREATE OR REPLACE FUNCTION stage_sample_projection(s biz_sample,uid text) RETURNS jsonb LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'library loaded sample details'; END $$;
      CREATE OR REPLACE FUNCTION dossier_view(uid text,roles text[],s biz_sample,d dossier_record,cfg dossier_template,details boolean)
        RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'library loaded dossier'; END $$;
    `);
    assert.equal((await search({})).rows.length, 12);
    assert.equal((await search({ q: '样品35', stage: '未实收' })).total, 1);
  });
});
