const test = require('node:test');
const assert = require('node:assert/strict');
function harness() {
  const store = new Map(); const modals = []; const sheets = []; const notifications = [];
  let fail = false;
  global.wx = {
    getStorageSync: (k) => structuredClone(store.get(k)),
    setStorageSync: (k, value) => { if (fail) throw new Error('disk full'); store.set(k,structuredClone(value)); },
    removeStorageSync: (k) => store.delete(k),
    showToast: (v) => notifications.push(v.title),
    showModal: (o) => o.success(modals.shift() || {confirm:false}),
    showActionSheet: (o) => { assert.ok(o.itemList.length <= 6); const index = sheets.shift(); if (index === undefined) o.fail(); else o.success({tapIndex:index}); },
    setNavigationBarTitle() {}, enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {},
  };
  const servicePath = require.resolve('../services/mock-api'); delete require.cache[servicePath];
  const api = require(servicePath);
  const cloudPath = require.resolve('../services/warehouse-api');
  require.cache[cloudPath] = { id: cloudPath, filename: cloudPath, loaded: true, exports: api };
  function page(name) {
    let definition; global.Page = (v) => { definition = v; };
    const file = require.resolve(`../pages/${name}/index`); delete require.cache[file]; require(file);
    return Object.assign({},definition,{data:structuredClone(definition.data),setData(values) {
      for (const [key,value] of Object.entries(values)) {
        const parts = key.replace(/\[(\d+)\]/g,'.$1').split('.'); let target = this.data;
        for (const part of parts.slice(0,-1)) target = target[part];
        target[parts[parts.length-1]] = value;
      }
    }});
  }
  return {api,page,modals,sheets,notifications,fail:(v) => {fail=v;}};
}
const event = (index,field,value) => ({currentTarget:{dataset:{index,field}},detail:{value}});

test('parcel-selected receiving survives persistence failure and retries once without duplicate units',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const original = (await h.api.getSample('sample-2')).units.length;
  const p = h.page('sample-receive'); p.onLoad({id:'sample-2'}); await p.onShow();
  p.input(event(0,'quantity','2')); p.input(event(0,'note','部分到货，余件待补'));
  h.modals.push({confirm:true}); h.fail(true); await p.submit();
  assert.equal((await h.api.getSample('sample-2')).units.length,original);
  assert.equal(p.data.entries[0].quantity,'2'); assert.equal(p.data.saving,false);
  const retryId = p.commandId; assert.ok(retryId);
  h.fail(false); h.modals.push({confirm:true}); await p.submit();
  assert.equal(p.commandId,retryId);
  const got = await h.api.getSample('sample-2'); assert.equal(got.units.length,original+2);
  assert.equal(got.sample.remainingQuantity,4); assert.equal(p.data.partial,true);
  h.modals.push({confirm:true}); await p.submit();
  assert.equal((await h.api.getSample('sample-2')).units.length,original+2);
});

test('parcel select-all receives only matching lines and preserves filter on return',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = h.page('sample-receive'); p.onLoad({}); await p.onShow();
  const query = p.data.entries[0].parcelText;
  p.parcelSearch({detail:{value:query}}); p.toggleAll();
  const matching = p.data.entries.filter((v) => v.parcelText === query);
  assert.equal(p.data.selectedCount,matching.length);
  assert.ok(p.data.entries.filter((v) => v.parcelText !== query).every((v) => !v.checked));
  await p.onShow(); assert.equal(p.data.parcelQuery,query);
  h.modals.push({confirm:true}); await p.submit();
  for (const row of p.data.entries) {
    const got = await h.api.getSample(row.id);
    assert.equal(got.units.length,row.parcelText === query ? row.expectedQuantity : 0);
  }
});

test('another buyer cannot display full logistics even if a prior tab remained selected',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('buyer-chen');
  const p = h.page('sample-detail'); p.onLoad({id:'sample-1'}); p.data.tab='logistics'; await p.refresh();
  assert.equal(p.data.tab,'archive'); assert.ok(!p.data.tabs.some((t) => t.value === 'logistics'));
  assert.equal(p.data.sample.trackingNo,undefined); assert.equal(p.data.sample.cost,undefined);
  assert.deepEqual(p.data.logs,[]);
});

test('individual disposal changes only the explicitly selected physical units',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = h.page('sample-detail'); p.onLoad({id:'sample-3'}); await p.refresh();
  const before = p.data.units.map((u) => u.id); assert.ok(before.length >= 3);
  const selected = [before[0],before[2]];
  selected.forEach((id) => p.toggleUnit({currentTarget:{dataset:{id}}}));
  h.sheets.push(0); h.modals.push({confirm:true,content:'拍摄使用完毕'},{confirm:true}); await p.dispose();
  const got = await h.api.getSample('sample-3');
  assert.deepEqual(got.units.filter((u) => u.status === 'consumed').map((u) => u.id),selected);
  assert.equal(got.sample.stockQuantity,before.length-selected.length);
  assert.ok(got.units.filter((u) => !selected.includes(u.id)).every((u) => u.status === 'stored'));
});

test('admin shelf drilldown retains archived physical stock while normal library hides archive',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  await h.api.deleteSample('sample-3');
  const p = h.page('samples'); await p.refresh();
  assert.ok(!p.data.filtered.some((s) => s.id === 'sample-3'));
  p.openShelf({currentTarget:{dataset:{id:'shelf-a'}}});
  const archived = p.data.filtered.find((s) => s.id === 'sample-3');
  assert.ok(archived && archived.deleted); assert.equal(archived.stockQuantity,4);
  const listedStock = p.data.filtered.flatMap((s) => s.units).filter((u) => u.status === 'stored' && u.shelfId === 'shelf-a').length;
  assert.equal(listedStock,p.data.shelves.find((s) => s.id === 'shelf-a').stockQuantity);
  p.resetFilters(); assert.ok(!p.data.filtered.some((s) => s.id === 'sample-3'));
});

test('assigned unclaimed parcel task lets buyer append followup without administrator access',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const {exception} = await h.api.openUnclaimedParcel({carrier:'顺丰速运',trackingNo:'SF-UNKNOWN-PAGE',note:'包裹待认领',assigneeId:'buyer-lin'});
  await h.api.switchUser('buyer-lin');
  const p = h.page('samples'); await p.refresh();
  const task = p.data.tasks.find((t) => t.exceptionId === exception.id); assert.ok(task);
  h.modals.push({confirm:true,content:'已联系供应商核对清单'});
  await p.taskOpen({currentTarget:{dataset:{id:task.id}}});
  const latest = (await h.api.getSnapshot()).unclaimedExceptions.find((e) => e.id === exception.id);
  assert.equal(latest.notes.at(-1).note,'已联系供应商核对清单');
  assert.equal(latest.status,'open');
});

test('draft cleanup failure after committed save cannot duplicate the submitted shipment',async () => {
  const h = harness(); await h.api.getSnapshot();
  const before = (await h.api.getSnapshot()).samples.length;
  const p = h.page('sample-form'); await p.onLoad({});
  p.data.form = {...p.data.form,name:'杯子逐件测试',category:['家居生活','杯壶器皿'],supplier:'供应商',quantity:'2',trackingNo:'SF-DRAFT-CLEANUP'};
  wx.removeStorageSync = () => {throw new Error('draft locked');};
  let destination; wx.redirectTo = (v) => {destination=v.url;};
  await p.submit();
  assert.ok(p.data.id); assert.match(destination,/sample-detail/);
  assert.equal((await h.api.getSnapshot()).samples.length,before+1);
  await p.submit();
  assert.equal((await h.api.getSnapshot()).samples.length,before+1);
});

test('assigned non-owner buyer sees actionable exception while full logistics remain private',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const exception = await h.api.openException('sample-1',{kind:'other',note:'请核对规格',assigneeId:'buyer-chen'});
  await h.api.switchUser('buyer-chen');
  const p = h.page('sample-detail'); p.onLoad({id:'sample-1'}); await p.refresh();
  assert.ok(p.data.exceptions.some((e) => e.id === exception.id));
  assert.equal(p.data.sample.logisticsVisible,false); assert.equal(p.data.sample.trackingNo,undefined);
  h.modals.push({confirm:true,content:'已核对规格一致'});
  await p.exceptionNote({currentTarget:{dataset:{id:exception.id}}});
  assert.equal(p.data.exceptions.find((e) => e.id === exception.id).notes.at(-1).note,'已核对规格一致');
});
