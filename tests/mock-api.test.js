const test = require('node:test');
const assert = require('node:assert/strict');
const path = require.resolve('../services/mock-api');
const KEY = 'senche.samples.prototype.v1.4';
function harness(initial = new Map()) {
  const store = initial; let fail = false;
  global.wx = { getStorageSync: (k) => structuredClone(store.get(k)), setStorageSync: (k, v) => { if (fail) throw new Error('disk full'); store.set(k, structuredClone(v)); }, removeStorageSync: (k) => store.delete(k) };
  delete require.cache[path];
  return { api: require(path), store, failure: (v) => { fail = v; }, reload: () => { delete require.cache[path]; return require(path); } };
}
// 收货编号要求 16-96 位字母数字与连字符；旧短编号的兼容性由最后一条用例单独覆盖
const cmd = (name) => `receive-202611230000-${name}`;
const fields = (trackingNo, typeId) => ({ name: '测试杯', brand: '测试', category: ['家居生活', '杯壶器皿'], spec: '350 mL', supplier: '厂家', quantity: 5, carrier: '顺丰速运', trackingNo, images: [], typeId });
async function shipped(h, trackingNo = 'SFTEST', typeId) { const v = await h.api.saveSample(fields(trackingNo, typeId)); await h.api.shipSample(v.id); return v; }
test('type aggregation, parcels, partial receiving, replay, terminal disposal and archive stock', async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const a = await shipped(h); const b = await shipped(h, 'SFTEST', a.typeId);
  assert.equal(a.parcelId, b.parcelId); assert.equal(a.typeId, b.typeId);
  const entries = [{ id: a.id, quantity: 3, shelfId: 'shelf-a', note: '缺2' }];
  await h.api.receiveSamples(entries, cmd('first'));
  const first = await h.api.getSample(a.id); assert.equal(first.sample.stockQuantity, 3); assert.equal(first.sample.remainingQuantity, 2); assert.equal(first.exceptions.length, 1);
  await h.api.receiveSamples(entries, cmd('first')); assert.equal((await h.api.getSample(a.id)).units.length, 3);
  await assert.rejects(h.api.receiveSamples([{ ...entries[0], quantity: 2 }], cmd('first')));
  await assert.rejects(h.api.receiveSamples([{ ...entries[0], quantity: 4 }], cmd('over')));
  await h.api.receiveSamples([{ id: a.id, quantity: 2, shelfId: 'shelf-a' }], cmd('second'));
  await h.api.resolveException(first.exceptions[0].id, { resolution: '已补收' });
  const full = await h.api.getSample(a.id); assert.equal(full.units.length, 5); assert.equal(full.sample.remainingQuantity, 0);
  assert.equal(new Set(full.units.map((u) => u.code)).size, 5); assert.ok(full.units.every((u) => u.code.startsWith(`${a.typeCode}-`)));
  for (const [i, action] of ['consumed', 'returned', 'scrapped'].entries()) await h.api.disposeUnits(a.id, [full.units[i].id], action, '测试原因', '供应商 SF123');
  await assert.rejects(h.api.disposeUnits(a.id, [full.units[0].id], 'consumed', '重复'));
  await h.api.deleteSample(a.id); assert.equal((await h.api.getSample(a.id)).sample.stockQuantity, 2);
  const snap = await h.api.getSnapshot(); assert.equal(snap.types.find((t) => t.id === a.typeId).stockQuantity, 2); assert.ok(snap.archivedSamples.some((v) => v.id === a.id));
  const reloaded = h.reload(); assert.equal((await reloaded.getSample(a.id)).sample.stockQuantity, 2);
});
test('all-or-nothing storage failures, duplicate batch, shortclose zero and no extra receipt', async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin'); const a = await shipped(h);
  const before = structuredClone(h.store.get(KEY)); h.failure(true);
  await assert.rejects(h.api.receiveSamples([{ id: a.id, quantity: 5, shelfId: 'shelf-a' }], cmd('fail')), /disk full/);
  h.failure(false); assert.deepEqual(h.store.get(KEY), before); assert.equal((await h.api.getSample(a.id)).units.length, 0);
  await assert.rejects(h.api.receiveSamples([{ id: a.id, quantity: 1, shelfId: 'shelf-a', note: '缺' }, { id: a.id, quantity: 1, shelfId: 'shelf-a', note: '缺' }], cmd('duplicate')));
  const e = await h.api.openException(a.id, { kind: 'quantity', note: '未到货' });
  await h.api.resolveException(e.id, { resolution: '确认不再补寄', shortClose: true });
  const v = await h.api.getSample(a.id); assert.equal(v.sample.remainingQuantity, 0); assert.equal(v.sample.historicalGap, 5); assert.equal(v.units.length, 0);
  await assert.rejects(h.api.receiveSamples([{ id: a.id, quantity: 1, shelfId: 'shelf-a' }], cmd('late')));
});
test('unclaimed parcel linking never creates stock; identity handover preserves creator and denies disabled user', async () => {
  const h = harness(); await h.api.getSnapshot(); const a = await shipped(h, 'SFMISSING'); await h.api.switchUser('admin');
  const parcel = { carrier: '顺丰速运', trackingNo: 'SFMISSING', note: '待认领' };
  await assert.rejects(h.api.openUnclaimedParcel({ ...parcel, assigneeId: 'buyer-lin' }), /负责人/);
  const { exception } = await h.api.openUnclaimedParcel({ ...parcel, assigneeId: 'buyer-chen' });
  const b = await shipped(h, 'OTHER'); const before = h.store.get(KEY).units.length;
  await assert.rejects(h.api.linkParcelException(exception.id, b.id));
  await assert.rejects(h.api.resolveException(exception.id, { resolution: '未认领' }));
  await h.api.linkParcelException(exception.id, a.id); await assert.rejects(h.api.linkParcelException(exception.id, a.id)); assert.equal(h.store.get(KEY).units.length, before);
  await h.api.handoverUser('buyer-lin', 'buyer-chen');
  const got = await h.api.getSample(a.id); assert.equal(got.sample.submitterId, 'buyer-lin'); assert.equal(got.sample.ownerId, 'buyer-chen'); assert.equal(got.exceptions[0].assigneeId, 'buyer-chen');
  await assert.rejects(h.api.switchUser('buyer-lin')); await assert.rejects(h.api.handoverUser('admin', 'buyer-chen'));
  // Simulate a disabled persisted current identity, including reads and command replay.
  const state = h.store.get(KEY); state.userId = 'buyer-lin'; h.store.set(KEY, state); const reload = h.reload(); await assert.rejects(reload.getSnapshot(), /停用/);
});
test('buyer privacy, permission guards and identifier whitelist', async () => {
  const h = harness(); await h.api.getSnapshot(); const a = await shipped(h, 'SECRET');
  await h.api.switchUser('admin'); await h.api.saveSample({ ...(await h.api.getSample(a.id)).sample, cost: '99', contact: 'SECRET CONTACT' }, a.id);
  await h.api.switchUser('buyer-chen'); const other = await h.api.getSample(a.id);
  assert.equal(other.sample.cost, undefined); assert.equal(other.sample.contact, undefined); assert.equal(other.sample.trackingNo, undefined); assert.equal(other.sample.parcelId, undefined); assert.deepEqual(other.logs, []);
  assert.ok(!(await h.api.getSnapshot()).parcels.some((p) => p.trackingNo === 'SECRET'));
  await assert.rejects(h.api.receiveSamples([{ id: a.id, quantity: 5, shelfId: 'shelf-a' }], cmd('x')));
  await assert.rejects(h.api.disposeUnits(a.id, ['fake'], 'consumed', 'x')); await assert.rejects(h.api.addUser({ name: 'x', role: 'admin' }));
  const b = await h.api.saveSample({ ...fields('SAFE'), ownerId: 'admin', code: 'HACK', units: [{}], role: 'admin' }); assert.equal(b.ownerId, 'buyer-chen'); assert.notEqual(b.code, 'HACK'); assert.equal(b.units.length, 0);
});
test('non destructive v1 import and malformed saved state rejection', async () => {
  const old = { version: 1, sequence: 1, logSequence: 0, userId: 'admin', shelves: [{ id: 's', name: 'A' }], logs: [], samples: [{ ...fields('OLD'), id: 'old', code: 'OLD-CUP', ownerId: 'buyer-lin', status: 'stored', deleted: true, receipt: { quantity: 2, shelfId: 's', receivedAt: '2026-01-01' } }] };
  const h = harness(new Map([['senche.samples.prototype.v1', old]])); const got = await h.api.getSnapshot(); assert.equal(got.types[0].stockQuantity, 2); assert.equal(got.archivedSamples[0].code, 'OLD-CUP'); assert.deepEqual(h.store.get('senche.samples.prototype.v1'), old);
  const bad = harness(new Map([[KEY, { version: 1.4 }]])); await assert.rejects(bad.api.getSnapshot(), /格式无效/); assert.deepEqual(bad.store.get(KEY), { version: 1.4 });
});
test('legacy type code resolves complete aggregate and corrupted references never silently reset', async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const a = (await h.api.getSample('sample-3')).sample;
  const second = await shipped(h, 'REPEAT', a.typeId);
  await h.api.receiveSamples([{ id: second.id, quantity: 5, shelfId: 'shelf-a' }], cmd('repeat'));
  const result = await h.api.resolveCode(a.typeCode); assert.equal(result.kind, 'type'); assert.equal(result.type.stockQuantity, 9); assert.equal(result.samples.length, 2);
  assert.equal((await h.api.resolveCode(a.id)).kind, 'sample');
  const corrupted = h.store.get(KEY); corrupted.samples[0].typeId = 'missing'; h.store.set(KEY, corrupted); const fresh = h.reload(); await assert.rejects(fresh.getSnapshot(), /引用无效/); assert.equal(h.store.get(KEY).samples[0].typeId, 'missing');
});
test('assigned nonowner can follow own exception without logistics; archive tasks route administrators', async () => {
  const h = harness(); await h.api.getSnapshot(); const a = await h.api.saveSample(fields('PRIVATE-WAYBILL'));
  const e = await h.api.openException(a.id, { kind: 'other', note: '请协助确认', assigneeId: 'buyer-chen' });
  await h.api.switchUser('buyer-chen');
  const detail = await h.api.getSample(a.id); assert.equal(detail.exceptions[0].id, e.id); assert.equal(detail.exceptions[0].parcelId, undefined); assert.equal(detail.sample.trackingNo, undefined);
  await h.api.addExceptionNote(e.id, '已联系原负责人'); assert.equal((await h.api.getSample(a.id)).exceptions[0].notes.length, 1);
  await h.api.switchUser('buyer-lin'); await h.api.deleteSample(a.id);
  assert.ok(!(await h.api.getSnapshot()).tasks.some((t) => t.sampleId === a.id));
  await h.api.switchUser('buyer-chen'); assert.ok(!(await h.api.getSnapshot()).tasks.some((t) => t.sampleId === a.id)); assert.equal(await h.api.getSample(a.id), null);
  await assert.rejects(h.api.addExceptionNote(e.id, '已归档禁止买手处理'));
  await h.api.switchUser('admin'); const pending = (await h.api.getSnapshot()).tasks.filter((t) => t.sampleId === a.id); assert.equal(pending.length, 2); assert.ok(pending.every((t) => t.assigneeId === 'admin' && /管理员接管/.test(t.reason)));
  await h.api.shipSample(a.id); await h.api.addExceptionNote(e.id, '管理员继续处理');
});

test('legacy short operation id replays with the old fingerprint algorithm', async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const a = await shipped(h, 'SFLEGACY');
  const entries = [{ id: a.id, quantity: 5, shelfId: 'shelf-a' }];
  const first = await h.api.receiveSamples(entries, cmd('legacy-anchor'));
  // 把这笔记录改写成旧形状：无版本号、旧算法指纹、无格式约束的短编号
  const state = h.store.get(KEY);
  const key = Object.keys(state.commands).find((k) => k.endsWith('legacy-anchor'));
  state.commands['admin:legacy'] = { fingerprint: JSON.stringify(entries), result: state.commands[key].result };
  delete state.commands[key];
  h.store.set(KEY, state);
  const reloaded = h.reload();
  assert.deepEqual(await reloaded.receiveSamples(entries, 'legacy'), first);
  assert.equal((await reloaded.getSample(a.id)).units.length, 5);
  // 旧编号仍走旧算法：内容变了就冲突，不会因为编号短而假命中
  await assert.rejects(reloaded.receiveSamples([{ ...entries[0], quantity: 4, note: '改' }], 'legacy'));
  assert.equal((await reloaded.getSample(a.id)).units.length, 5);
});

test('edit audit keeps immutable before/after and historical role; confidential values follow current reader rights', async () => {
  const h = harness();
  await h.api.switchUser('buyer-lin');
  const created = await h.api.saveSample(fields('AUDIT-1'));
  let state = h.store.get(KEY);
  state.userId = 'admin';
  state.users.find((row) => row.id === 'admin').sensitiveView = true;
  const { createWarehouseApi } = require('../cloudfunctions/sencheWarehouse/warehouse');
  const api = createWarehouseApi(() => state, (candidate) => { state = candidate; });
  await api.saveSample({name: '更新后的商品', cost: '100.25', contact:'专人联系方式'}, created.id);
  const edit = (await api.getSample(created.id)).logs[0];
  assert.equal(edit.actorRole, 'admin');
  assert.equal(edit.sampleCode, created.code);
  assert.deepEqual(edit.changes.find((v) => v.field === '样品名称'), { field:'样品名称', before:created.name, after:'更新后的商品' });
  assert.equal(edit.changes.find((v) => v.field === '成本').after, '100.25');
  await api.saveSample({name:'再次改名'}, created.id);
  state.userId = 'buyer-lin';
  for (const logs of [(await api.getSnapshot()).logs, (await api.getSample(created.id)).logs]) {
    const original = logs.find((row) => row.id === edit.id);
    assert.equal(original.sampleName, '更新后的商品');
    assert.equal(original.changes.length, 1);
    assert.ok(!JSON.stringify(original).includes('100.25'));
    assert.ok(!JSON.stringify(original).includes('专人联系方式'));
  }
  state.userId = 'admin';
  await api.deleteSample(created.id);
  assert.ok((await api.getSnapshot()).logs.find((row) => row.id === edit.id).archived);
  const sensitivity = state.users.find((row) => row.id === 'admin');
  sensitivity.sensitiveView = false;
  assert.equal((await api.getSample(created.id)).logs.find((row) => row.id === edit.id).changes.length,1);
});

test('physical scan audit checks reader and target in the transaction and deduplicates one scan attempt', async () => {
  const h = harness(); await h.api.switchUser('buyer-lin');
  const id = (await h.api.getSnapshot()).samples[0].id;
  const scan = 'scan-preview-0000001';
  await h.api.recordCameraScan('sample',id,'buyer-lin',scan);
  await h.api.recordCameraScan('sample',id,'buyer-lin',scan);
  await assert.rejects(h.api.recordCameraScan('shelf','shelf-a','buyer-lin',scan));
  await assert.rejects(h.api.recordCameraScan('sample',id,'admin','scan-preview-0000002'));
  await assert.rejects(h.api.recordCameraScan('shelf','missing','buyer-lin','scan-preview-0000003'));
  await h.api.recordCameraScan('shelf','shelf-a','buyer-lin','scan-preview-0000004');
  await h.api.switchUser('admin');
  const logs = (await h.api.getSnapshot()).logs.filter((row) => row.detail === '相机识别');
  assert.equal(logs.length,2);
  assert.equal(logs[1].objectId,id);
  assert.equal(logs[1].actorId,'buyer-lin');
  assert.equal(logs[0].objectKind,'shelf');
  assert.ok(!JSON.stringify(logs).includes('scan-preview'));
  await h.api.deleteSample(id);
  await h.api.switchUser('buyer-lin');
  await assert.rejects(h.api.recordCameraScan('sample',id,'buyer-lin','scan-preview-0000005'));
});
