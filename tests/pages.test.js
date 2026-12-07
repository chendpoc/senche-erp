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
    pageScrollTo() {}, setNavigationBarTitle() {}, enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {},
  };
  const servicePath = require.resolve('../services/mock-api'); delete require.cache[servicePath];
  const api = require(servicePath);
  const cloudPath = require.resolve('../apps/miniprogram/services/warehouse-api');
  require.cache[cloudPath] = { id: cloudPath, filename: cloudPath, loaded: true, exports: api };
  function page(name) {
    let definition; global.Page = (v) => { definition = v; };
    const file = require.resolve(['samples', 'shelves'].includes(name) ? `../apps/miniprogram/pages/${name}/index.ts` : `../apps/miniprogram/pages/${name}/index`); delete require.cache[file]; require(file);
    return Object.assign({},definition,{data:structuredClone(definition.data),setData(values) {
      for (const [key,value] of Object.entries(values)) {
        const parts = key.replace(/\[(\d+)\]/g,'.$1').split('.'); let target = this.data;
        for (const part of parts.slice(0,-1)) target = target[part];
        target[parts[parts.length-1]] = value;
      }
    }});
  }
  return {api,page,modals,sheets,notifications,store,fail:(v) => {fail=v;}};
}
const event = (index,field,value) => ({currentTarget:{dataset:{index,field}},detail:{value}});
const tap = (index) => ({currentTarget:{dataset:{index}}});
const pick = (value) => ({detail:{value}});

test('offline demonstration can switch from the external buyer to internal buyer and administrator', async () => {
  const h = harness();
  const page = h.page('samples');
  await page.refresh();
  assert.deepEqual(page.data.users.map(user => user.id), ['buyer-lin']);
  assert.deepEqual(page.data.demoPersonas.map(user => user.role), ['buyer', 'internalBuyer', 'admin']);
  h.sheets.push(1);
  await page.switchRole();
  assert.equal(page.data.user.role, 'internalBuyer');
  h.sheets.push(2);
  await page.switchRole();
  assert.equal(page.data.user.role, 'admin');
});

test('administrator library card opens the scoped sheet and buyer card keeps the full detail route', async () => {
  const h = harness(); const p = h.page('samples'); const visited = [];
  global.wx.navigateTo = ({url}) => visited.push(url);
  await p.onShow();
  const open = () => p.openLibrarySample({detail:{id:'sample-2'}});
  await open();
  assert.deepEqual(visited, ['/pages/sample-detail/index?id=sample-2']);
  await h.api.switchUser('admin'); await p.onShow();
  const source = await h.api.getSample('sample-2');
  await open();
  assert.equal(p.data.quickId, 'sample-2');
  assert.equal(p.data.quickSample.code, source.sample.code);
  assert.equal(p.data.quickSample.submitter, source.sample.submitterName);
  assert.equal(p.data.quickSample.canReceive, source.sample.canReceive);
  h.api.getSample = async () => ({...source, sample:{...source.sample, sensitiveVisible:false, cost:'frozen',contact:'frozen'}});
  await open();
  assert.equal(p.data.quickSample.privateVisible, false);
  assert.equal(p.data.quickSample.cost, '');
  assert.equal(p.data.quickSample.contact, '');
  const pending = deferred(); h.api.getSample = () => pending.promise;
  const first = open(); p.onHide(); pending.resolve(source); await first;
  assert.equal(p.data.quickId, '');
  assert.equal(p.data.quickSample, null);
  h.api.getSample = async () => ({...source,user:{...source.user,id:'other'}});
  await p.onShow(); await open();
  assert.equal(p.data.quickSample, null);
  assert.match(p.data.quickError, /身份/);

  const prior = await h.api.getSnapshot();
  const refreshing = deferred(); const opening = deferred();
  h.api.getSnapshot = () => refreshing.promise;
  h.api.getSample = () => opening.promise;
  const refresh = p.refresh(); const oldOpen = open();
  refreshing.resolve({...prior, user:{id:'lin',role:'buyer',active:true}});
  await refresh;
  opening.resolve(source); await oldOpen;
  assert.equal(p.data.user.role, 'buyer');
  assert.equal(p.data.quickId, '');
  assert.equal(p.data.quickSample, null);
});

const confirmTap = {detail:{index:1}};
const cancelTap = {detail:{index:0}};

// 逐条填件数并选货架；「全部到货」是显式动作，测试也走同一个入口
function fill(p,index,quantity,{shelf='shelf-a',note=''} = {}) {
  p.input(event(index,'quantity',String(quantity)));
  p.openShelf(tap(index)); p.pickShelf(pick(shelf));
  if (note) p.input(event(index,'note',note));
}
async function receiptPage(h,id) {
  const p = h.page('sample-receive'); p.onLoad(id ? {id} : {}); await p.onShow(); return p;
}
const mine = (h,commandId) => h.store.get('senche.samples.prototype.v1.4').receipts.filter((r) => r.commandBy === 'admin' && r.commandId === commandId);
// 核实回包的可控顺序：由测试决定哪一次查询先返回，复现乱序到达
const deferred = () => {
  const box = {};
  box.promise = new Promise((resolve,reject) => { box.resolve = resolve; box.reject = reject; });
  return box;
};
const until = async (ready) => {
  for (let i = 0; i < 100 && !ready(); i += 1) await new Promise((resolve) => setTimeout(resolve,1));
  assert.ok(ready());
};

test('select-all never prefills quantities or shelves and cannot write',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h);
  const before = (await h.api.getSnapshot()).counts.stock;
  assert.ok(p.data.entries.length > 1);
  assert.ok(p.data.entries.every((entry) => entry.quantity === '' && entry.shelfId === ''));
  p.toggleAll();
  assert.ok(p.data.entries.every((entry) => entry.quantity === '' && entry.shelfId === ''));
  assert.equal(p.data.selectedCount,p.data.entries.length);
  await p.submit();
  assert.equal(p.data.dialogVisible,false);
  assert.match(p.data.error,/请填写本次实收件数/);
  assert.equal((await h.api.getSnapshot()).counts.stock,before);
});

test('explicit all-arrived button fills only after tap',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h,'sample-2');
  assert.equal(p.data.entries[0].quantity,'');
  p.fillExpected(tap(0));
  assert.equal(p.data.entries[0].quantity,String(p.data.entries[0].expectedQuantity));
  assert.equal(p.data.entries[0].shelfId,'');
});

test('selected row without quantity is blocked',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h,'sample-2');
  const before = (await h.api.getSnapshot()).counts.stock;
  const expected = p.data.entries[0].expectedQuantity;
  p.openShelf(tap(0)); p.pickShelf(pick('shelf-a'));
  await p.submit();
  assert.match(p.data.error,/请填写本次实收件数/);
  p.input(event(0,'quantity',String(expected + 1))); await p.submit();
  assert.match(p.data.error,/本次实收应为 1 至/);
  p.input(event(0,'quantity','')); p.openShelf(tap(0)); p.pickShelf(pick('')); await p.submit();
  assert.match(p.data.error,/请填写本次实收件数/);
  assert.equal((await h.api.getSnapshot()).counts.stock,before);
});

test('blank quantity is reported as missing instead of out of range',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h,'sample-2');
  const before = (await h.api.getSnapshot()).counts.stock;
  p.openShelf(tap(0)); p.pickShelf(pick('shelf-a'));
  for (const blank of ['', '  ', null]) {
    p.setData({'entries[0].quantity':blank});
    await p.submit();
    assert.match(p.data.error,/请填写本次实收件数/);
    assert.equal(p.data.dialogVisible,false);
  }
  assert.equal((await h.api.getSnapshot()).counts.stock,before);
});

test('filled receipt records exactly the entered quantity',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h,'sample-2');
  const expected = p.data.entries[0].expectedQuantity;
  fill(p,0,expected - 1,{note:'外箱少 1 件'});
  await p.submit(); assert.equal(p.data.dialogVisible,true);
  await p.dialogAction(confirmTap);
  const got = await h.api.getSample('sample-2');
  assert.equal(got.units.length,expected - 1);
  assert.equal(got.sample.remainingQuantity,1);
  assert.equal(got.exceptions.length,1);
  assert.equal(p.data.phase,'done'); assert.equal(p.data.partial,true);
});

test('parcel-selected receiving survives persistence failure and retries once without duplicate units',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const original = (await h.api.getSample('sample-2')).units.length;
  const used = []; const real = h.api.receiveSamples.bind(h.api);
  h.api.receiveSamples = (...args) => { used.push(args[1]); return real(...args); };
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'部分到货，余件待补'});
  h.fail(true); await p.submit(); await p.dialogAction(confirmTap);
  assert.equal((await h.api.getSample('sample-2')).units.length,original);
  assert.equal(p.data.entries[0].quantity,'2'); assert.equal(p.data.saving,false);
  assert.equal(p.data.phase,'edit');
  h.fail(false); await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(used.length,2); assert.equal(used[1],used[0]);
  const got = await h.api.getSample('sample-2'); assert.equal(got.units.length,original + 2);
  assert.equal(got.sample.remainingQuantity,4); assert.equal(p.data.partial,true);
  used.length = 0; await p.submit();
  assert.equal(used.length,0);
  assert.equal((await h.api.getSample('sample-2')).units.length,original + 2);
});

test('parcel select-all receives only matching lines and preserves filter on return',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h);
  const query = p.data.entries[0].parcelText;
  p.parcelSearch({detail:{value:query}}); p.toggleAll();
  const matching = p.data.entries.filter((v) => v.parcelText === query);
  assert.equal(p.data.selectedCount,matching.length);
  assert.ok(p.data.entries.filter((v) => v.parcelText !== query).every((v) => !v.checked));
  assert.ok(p.data.entries.every((entry) => entry.quantity === '' && entry.shelfId === ''));
  await p.onShow(); assert.equal(p.data.parcelQuery,query);
  await p.submit();
  assert.equal(p.data.dialogVisible,false);
  for (const row of p.data.entries) assert.equal((await h.api.getSample(row.id)).units.length,0);
  for (const [index,row] of p.data.entries.entries()) {
    if (row.parcelText !== query) continue;
    p.fillExpected(tap(index)); p.openShelf(tap(index)); p.pickShelf(pick('shelf-a'));
  }
  await p.submit(); await p.dialogAction(confirmTap);
  for (const row of p.data.entries) {
    const got = await h.api.getSample(row.id);
    assert.equal(got.units.length,row.parcelText === query ? row.expectedQuantity : 0);
  }
});

test('shelf invalidated before confirm is rejected without write',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h,'sample-2');
  const before = (await h.api.getSnapshot()).counts.stock;
  fill(p,0,2,{note:'缺 4 件'});
  await p.submit(); assert.equal(p.data.dialogVisible,true);
  // 货架没有删除动作，这里让冻结快照指向服务端已不存在的货架，等价于确认前失效
  p.setData({'pending.rows[0].shelfId':'shelf-gone'});
  await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'edit');
  assert.match(p.data.error,/请选择有效货架/);
  assert.equal(p.data.saving,false);
  assert.equal((await h.api.getSnapshot()).counts.stock,before);
});

test('double confirm taps produce one receipt',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const original = (await h.api.getSample('sample-2')).units.length;
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'缺 2 件'});
  await p.submit();
  const commandId = p.commandId;
  await Promise.all([p.dialogAction(confirmTap),p.dialogAction(confirmTap)]);
  assert.equal((await h.api.getSample('sample-2')).units.length,original + 2);
  assert.equal(mine(h,commandId).length,1);
});

test('own receipt whose response was lost is recovered by operation id',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const original = (await h.api.getSample('sample-2')).units.length;
  const real = h.api.receiveSamples.bind(h.api);
  h.api.receiveSamples = async (...args) => { await real(...args); throw new Error('网络中断'); };
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'缺 4 件'});
  await p.submit();
  const commandId = p.commandId; assert.ok(commandId);
  await p.dialogAction(confirmTap);
  // 响应丢了，但按操作编号查到本人这一笔，直接完成态，不判未知也不重写
  assert.equal(p.data.phase,'done');
  assert.equal(mine(h,commandId).length,1);
  h.api.receiveSamples = real;
  // 之后他人再收剩下的件：既不产生第二笔，也不改写已完成态
  const mate = await h.api.addUser({name:'管理员二',role:'admin'});
  await h.api.switchUser(mate.id);
  await h.api.receiveSamples([{id:'sample-2',quantity:2,shelfId:'shelf-b',note:'缺 4 件'}],'receive-202611230000-other');
  await h.api.switchUser('admin');
  assert.equal(p.data.phase,'done');
  assert.equal(mine(h,commandId).length,1);
  assert.equal((await h.api.getSample('sample-2')).units.length,original + 4);
});

test('another administrators receipt never marks my submission as done',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'缺 2 件'});
  h.fail(true); await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'edit');
  const carried = p.commandId; assert.ok(carried);
  h.fail(false);
  const mate = await h.api.addUser({name:'管理员二',role:'admin'});
  await h.api.switchUser(mate.id);
  await h.api.receiveSamples([{id:'sample-2',quantity:2,shelfId:'shelf-b',note:'缺 4 件'}],'receive-202611230000-mate');
  await h.api.switchUser('admin');
  await p.verifyAgain();
  assert.equal(p.data.phase,'edit');
  assert.equal(p.commandId,carried);
  assert.equal(mine(h,carried).length,0);
  assert.equal(p.data.pending.rows[0].quantity,2);
});

test('note edit after unknown result conflicts instead of silently succeeding',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const real = h.api.receiveSamples.bind(h.api);
  h.api.receiveSamples = async (...args) => { await real(...args); throw new Error('网络中断'); };
  const realCheck = h.api.receiptResult.bind(h.api);
  h.api.receiptResult = async () => ({status:'absent'});
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'外箱少 2 件'});
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'edit');
  const commandId = p.commandId;
  h.api.receiptResult = realCheck;
  p.input(event(0,'note','换个说法'));
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'done');
  assert.match(p.data.conflictMessage,/本次修改未生效/);
  const receipts = mine(h,commandId);
  assert.equal(receipts.length,1);
  assert.equal(receipts[0].note,'外箱少 2 件');
});

test('edited quantity after unknown result reuses the same operation id',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const used = []; const real = h.api.receiveSamples.bind(h.api);
  h.api.receiveSamples = async (...args) => { used.push(args[1]); await real(...args); throw new Error('网络中断'); };
  const realCheck = h.api.receiptResult.bind(h.api);
  let checks = 0;
  h.api.receiptResult = async (...args) => { checks += 1; return checks === 1 ? {status:'absent'} : realCheck(...args); };
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'缺 2 件'});
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'edit');
  p.input(event(0,'quantity','3')); p.input(event(0,'note','缺 1 件'));
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(used.length,2);
  assert.equal(new Set(used).size,1);
  assert.equal(p.data.phase,'done');
  assert.match(p.data.conflictMessage,/本次修改未生效/);
  const receipts = mine(h,used[0]);
  assert.equal(receipts.length,1);
  assert.equal(receipts[0].quantity,2);
});

test('cancelling the receipt dialog returns an editable page that submits again',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const original = (await h.api.getSample('sample-2')).units.length;
  const p = await receiptPage(h,'sample-2');
  const expected = p.data.entries[0].expectedQuantity;
  fill(p,0,expected);
  await p.submit();
  assert.equal(p.data.dialogVisible,true); assert.equal(p.data.phase,'pending');
  await p.dialogAction(cancelTap);
  assert.equal(p.data.dialogVisible,false); assert.equal(p.data.phase,'edit');
  assert.equal(p.data.entries[0].quantity,String(expected));
  // 直接关闭也要回到可提交的编辑态
  await p.submit(); assert.equal(p.data.dialogVisible,true);
  p.dialogClose();
  assert.equal(p.data.dialogVisible,false); assert.equal(p.data.phase,'edit');
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'done');
  assert.equal((await h.api.getSample('sample-2')).units.length,original + expected);
});

test('inconsistent verification allows no write and keeps the operation id',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const original = (await h.api.getSample('sample-2')).units.length;
  const real = h.api.receiveSamples.bind(h.api);
  h.api.receiveSamples = async (...args) => { await real(...args); throw new Error('网络中断'); };
  h.api.receiptResult = async () => ({ status: 'inconsistent' });
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'外箱少 4 件'});
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'inconsistent');
  assert.match(p.data.notice,/缺少原结果/);
  const commandId = p.commandId; assert.ok(commandId);
  assert.equal(mine(h,commandId).length,1);
  const attempted = [];
  h.api.receiveSamples = (...args) => { attempted.push(args[1]); return real(...args); };
  p.retryOriginal(); p.editAfterUnknown(); await p.verifyAgain(); await p.submit();
  assert.deepEqual(attempted,[]);
  assert.equal(p.data.phase,'inconsistent');
  assert.equal(p.commandId,commandId);
  assert.equal(mine(h,commandId).length,1);
  assert.equal((await h.api.getSample('sample-2')).units.length,original + 2);
});

test('conflict recovery reports the landed original instead of the rejected edit',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h,'sample-2');
  const expected = p.data.entries[0].expectedQuantity;
  const real = h.api.receiveSamples.bind(h.api);
  h.api.receiveSamples = async (...args) => { await real(...args); throw new Error('网络中断'); };
  const realCheck = h.api.receiptResult.bind(h.api);
  let checks = 0;
  h.api.receiptResult = async (...args) => { checks += 1; return checks === 1 ? {status:'absent'} : realCheck(...args); };
  fill(p,0,expected);
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'edit');
  const commandId = p.commandId; assert.ok(commandId);
  h.api.receiveSamples = real;
  // 原提交已全收落账，改成 2 件再提必冲突；恢复必须按原结果定性，不能按未生效的修改
  p.input(event(0,'quantity','2')); p.input(event(0,'note','只到 2 件'));
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'done');
  assert.match(p.data.conflictMessage,/本次修改未生效/);
  assert.equal(p.data.partial,false);
  const receipts = mine(h,commandId);
  assert.equal(receipts.length,1); assert.equal(receipts[0].quantity,expected);
  assert.equal((await h.api.getSample('sample-2')).sample.remainingQuantity,0);
});

test('conflict without a receipt record locks the page instead of offering a retry',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h,'sample-2');
  await h.api.receiveSamples([{id:'sample-2',quantity:1,shelfId:'shelf-a',note:'先到 1 件'}],'receive-202611230000-locked');
  p.commandId = 'receive-202611230000-locked';
  h.api.receiptResult = async () => ({ status: 'absent' });
  fill(p,0,2,{note:'缺 4 件'});
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'inconsistent');
  assert.match(p.data.notice,/数据不一致/);
  const attempted = []; const real = h.api.receiveSamples.bind(h.api);
  h.api.receiveSamples = (...args) => { attempted.push(args[1]); return real(...args); };
  p.retryOriginal(); await p.submit();
  assert.deepEqual(attempted,[]);
});

// 冲突锁按来源保持：absent 只是"这一时刻查不到"，不能作为解除同号冲突锁的依据
test('conflict lock survives repeated and failed verifications until the original result is found',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h,'sample-2');
  await h.api.receiveSamples([{id:'sample-2',quantity:1,shelfId:'shelf-a',note:'先到 1 件'}],'receive-202611230000-relock');
  p.commandId = 'receive-202611230000-relock';
  const realCheck = h.api.receiptResult.bind(h.api);
  h.api.receiptResult = async () => ({ status: 'absent' });
  fill(p,0,2,{note:'缺 4 件'});
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'inconsistent');
  const attempted = []; const real = h.api.receiveSamples.bind(h.api);
  h.api.receiveSamples = (...args) => { attempted.push(args[1]); return real(...args); };
  // 连续核实都查不到记录，锁必须跨查询保持，编号不换代；锁来自真实冲突，文案可以且必须称「编号冲突」
  await p.verifyAgain(); await p.verifyAgain();
  assert.equal(p.data.phase,'inconsistent');
  assert.match(p.data.notice,/数据不一致/);
  assert.match(p.data.notice,/编号冲突/);
  assert.equal(p.commandId,'receive-202611230000-relock');
  // 查询暂时不可用同样不解锁
  h.api.receiptResult = async () => { throw new Error('查询不可用'); };
  await p.verifyAgain();
  assert.equal(p.data.phase,'inconsistent');
  assert.equal(p.commandId,'receive-202611230000-relock');
  assert.deepEqual(attempted,[]);
  // 查到原结果：按原结果收尾，并明确本次修改未生效
  h.api.receiptResult = realCheck;
  await p.verifyAgain();
  assert.equal(p.data.phase,'done');
  assert.match(p.data.conflictMessage,/本次修改未生效/);
  assert.deepEqual(attempted,[]);
  assert.equal(mine(h,'receive-202611230000-relock').length,1);
});

// 纯结果未知没有冲突来源，既定恢复路径不能被锁死
test('plain unknown result still returns to an editable page after verification',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const originalWrite = h.api.receiveSamples.bind(h.api);
  h.api.receiveSamples = async () => { throw new Error('网络中断'); };
  h.api.receiptResult = async () => ({ status: 'absent' });
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'缺 4 件'});
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'edit');
  const commandId = p.commandId; assert.ok(commandId);
  await p.verifyAgain();
  assert.equal(p.data.phase,'edit');
  assert.equal(p.commandId,commandId);
  assert.equal(p.data.conflictMessage,'');
  // 仍可改稿重提，且沿用同一操作编号
  const used = [];
  h.api.receiveSamples = async (...args) => { used.push(args[1]); return originalWrite(...args); };
  p.input(event(0,'note','外箱少 4 件'));
  await p.submit(); await p.dialogAction(confirmTap);
  assert.deepEqual(used,[commandId]);
  assert.equal(p.data.phase,'done');
  assert.equal(mine(h,commandId).length,1);
});

// 迟到回包：查到原结果先返回后，先前那次「查不到」不得把完成态退回可编辑
test('a late absent answer never reopens a completed receipt',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const realWrite = h.api.receiveSamples.bind(h.api);
  const realCheck = h.api.receiptResult.bind(h.api);
  const writes = [];
  // 写入已落账但响应丢失：结果未知；首次查询也不可用，页面停在可重新核实的待核实态
  h.api.receiveSamples = async (...args) => { writes.push(args[1]); await realWrite(...args); throw new Error('网络中断'); };
  h.api.receiptResult = async () => { throw new Error('查询不可用'); };
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'缺 4 件'});
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'unverified');
  const commandId = p.commandId; assert.ok(commandId);
  assert.equal(mine(h,commandId).length,1);
  // 两次「重新核实」同时在飞，回包乱序：较新的先返回、较旧的（查不到）后返回
  const checks = [];
  h.api.receiptResult = () => { const box = deferred(); checks.push(box); return box.promise; };
  const older = p.verifyAgain();
  const newer = p.verifyAgain();
  await until(() => checks.length === 2);
  checks[1].resolve(await realCheck(commandId));
  await newer;
  assert.equal(p.data.phase,'done');
  assert.equal(p.commandId,'');
  checks[0].resolve({ status: 'absent' });
  await older;
  // 迟到的「查不到」既不能把 done 退回 edit，也不能改写完成态文案
  assert.equal(p.data.phase,'done');
  assert.equal(p.data.notice,'');
  assert.equal(p.data.error,'');
  assert.equal(p.commandId,'');
  assert.ok(!h.notifications.some((t) => /未查到本次收货记录/.test(t)));
  assert.equal(writes.length,1);
  assert.equal(mine(h,commandId).length,1);
});

// 迟到回包：旧核实抛错后返回，同样不能把完成态改成「暂时无法核实」或可编辑
test('a late failed query after completion cannot downgrade the receipt page',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const realWrite = h.api.receiveSamples.bind(h.api);
  const realCheck = h.api.receiptResult.bind(h.api);
  const writes = [];
  h.api.receiveSamples = async (...args) => { writes.push(args[1]); await realWrite(...args); throw new Error('网络中断'); };
  h.api.receiptResult = async () => { throw new Error('查询不可用'); };
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'缺 4 件'});
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'unverified');
  const commandId = p.commandId;
  const checks = [];
  h.api.receiptResult = () => { const box = deferred(); checks.push(box); return box.promise; };
  const older = p.verifyAgain();
  const newer = p.verifyAgain();
  await until(() => checks.length === 2);
  checks[1].resolve(await realCheck(commandId));
  await newer;
  assert.equal(p.data.phase,'done');
  checks[0].reject(new Error('查询不可用'));
  await older;
  assert.equal(p.data.phase,'done');
  assert.equal(p.data.notice,'');
  assert.ok(!h.notifications.some((t) => /暂时无法核实/.test(t)));
  assert.equal(writes.length,1);
  assert.equal(p.commandId,'');
  assert.equal(mine(h,commandId).length,1);
});

// 重复核实：完成后连续核实既不再查询也不改页，编号不复活
test('repeated verification after completion neither checks nor writes again',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = await receiptPage(h,'sample-2');
  fill(p,0,p.data.entries[0].expectedQuantity);
  await p.submit();
  const commandId = p.commandId; assert.ok(commandId);
  await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'done');
  assert.equal(p.commandId,'');
  let checks = 0; const writes = []; const realWrite = h.api.receiveSamples.bind(h.api);
  h.api.receiptResult = async () => { checks += 1; return { status: 'absent' }; };
  h.api.receiveSamples = (...args) => { writes.push(args[1]); return realWrite(...args); };
  await p.verifyAgain(); await p.verifyAgain();
  assert.equal(checks,0);
  assert.deepEqual(writes,[]);
  assert.equal(p.data.phase,'done');
  assert.equal(p.data.notice,'');
  assert.equal(p.commandId,'');
  assert.equal(mine(h,commandId).length,1);
});

// 旧回包跨操作：退出页面或在途期间改稿重提后，旧回包一律丢弃
test('a verification in flight is discarded once the page leaves or a new operation starts',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const writes = [];
  // 每次写入都不落账且响应丢失：页面停在待核实态，可反复核实
  h.api.receiveSamples = async (...args) => { writes.push(args[1]); throw new Error('网络中断'); };
  h.api.receiptResult = async () => { throw new Error('查询不可用'); };
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'缺 4 件'});
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'unverified');
  const commandId = p.commandId; assert.ok(commandId);
  const checks = [];
  h.api.receiptResult = () => { const box = deferred(); checks.push(box); return box.promise; };
  const leaving = p.verifyAgain();
  await until(() => checks.length === 1);
  // 核实请求还在路上就退出页面：回来的结果不得再写页面
  p.onUnload();
  checks[0].resolve({ status: 'found', result: [] });
  await leaving;
  assert.equal(p.data.phase,'unverified');
  assert.equal(p.data.pending.rows[0].quantity,2);
  assert.equal(p.commandId,commandId);
  assert.equal(writes.length,1);

  // 另一台页面：核实在路上时改稿重提（换操作），旧结果不得改写新的待确认内容
  const q = await receiptPage(h,'sample-2');
  h.api.receiptResult = async () => { throw new Error('查询不可用'); };
  fill(q,0,2,{note:'缺 4 件'});
  await q.submit(); await q.dialogAction(confirmTap);
  assert.equal(q.data.phase,'unverified');
  const checks2 = [];
  h.api.receiptResult = () => { const box = deferred(); checks2.push(box); return box.promise; };
  const inflight = q.verifyAgain();
  await until(() => checks2.length === 1);
  q.editAfterUnknown();
  assert.equal(q.data.phase,'edit');
  q.input(event(0,'note','外箱少 4 件'));
  await q.submit();
  assert.equal(q.data.phase,'pending');
  checks2[0].resolve({ status: 'absent' });
  await inflight;
  assert.equal(q.data.phase,'pending');
  assert.equal(q.data.notice,'');
  assert.equal(q.data.pending.rows[0].note,'外箱少 4 件');
  assert.equal(writes.length,2);
});

// 普通 inconsistent 只锁写入，不声称「修改未生效」：那句提示只属于真实同号冲突
test('a plain inconsistent verification locks writing without claiming the edit failed',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const realWrite = h.api.receiveSamples.bind(h.api);
  const realCheck = h.api.receiptResult.bind(h.api);
  // 写入已落账但响应丢失：页面从未收到同号冲突
  h.api.receiveSamples = async (...args) => { await realWrite(...args); throw new Error('网络中断'); };
  let checks = 0;
  // 首次查不到（普通结果未知），再次查到「有收货痕迹但缺原结果」，最后才取回原结果
  h.api.receiptResult = async (...args) => { checks += 1; return checks === 1 ? { status: 'absent' } : checks === 2 ? { status: 'inconsistent' } : realCheck(...args); };
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'缺 4 件'});
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'edit');
  const commandId = p.commandId; assert.ok(commandId);
  await p.verifyAgain();
  assert.equal(p.data.phase,'inconsistent');
  // 锁住同号写入
  const attempted = []; const stub = h.api.receiveSamples;
  h.api.receiveSamples = (...args) => { attempted.push(args[1]); return stub(...args); };
  p.retryOriginal(); p.editAfterUnknown(); await p.submit();
  assert.deepEqual(attempted,[]);
  assert.equal(p.data.phase,'inconsistent');
  assert.equal(p.commandId,commandId);
  assert.equal(p.data.conflictMessage,'');
  // 取回原结果：按原结果收尾，但不得冒充「本次修改未生效」——这里从来没有同号冲突
  await p.verifyAgain();
  assert.equal(p.data.phase,'done');
  assert.equal(p.data.conflictMessage,'');
  assert.deepEqual(attempted,[]);
  assert.equal(mine(h,commandId).length,1);
});

// 普通未知经 inconsistent 后查到 absent：锁态与编号不变，但文案只能提示记录需核实，不得称「编号冲突」
test('a plain unknown result that later reads absent asks for verification instead of claiming a number conflict',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const realWrite = h.api.receiveSamples.bind(h.api);
  // 写入已落账但响应丢失：页面从未收到同号冲突
  h.api.receiveSamples = async (...args) => { await realWrite(...args); throw new Error('网络中断'); };
  let checks = 0;
  // 首次「有收货痕迹但缺原结果」，之后查不到
  h.api.receiptResult = async () => { checks += 1; return checks === 1 ? { status: 'inconsistent' } : { status: 'absent' }; };
  const p = await receiptPage(h,'sample-2');
  fill(p,0,2,{note:'缺 4 件'});
  await p.submit(); await p.dialogAction(confirmTap);
  assert.equal(p.data.phase,'inconsistent');
  const commandId = p.commandId; assert.ok(commandId);
  assert.equal(mine(h,commandId).length,1);
  await p.verifyAgain();
  // 锁态与编号保持：仍只做只读核实
  assert.equal(p.data.phase,'inconsistent');
  assert.equal(p.commandId,commandId);
  assert.doesNotMatch(p.data.notice,/编号冲突/);
  assert.match(p.data.notice,/需人工核实/);
  assert.equal(p.data.conflictMessage,'');
  // 不得因此放开同号写入
  const attempted = []; const stub = h.api.receiveSamples;
  h.api.receiveSamples = (...args) => { attempted.push(args[1]); return stub(...args); };
  p.retryOriginal(); p.editAfterUnknown(); await p.submit();
  assert.deepEqual(attempted,[]);
  assert.equal(p.data.phase,'inconsistent');
  assert.equal(p.commandId,commandId);
  assert.equal(mine(h,commandId).length,1);
});

test('another buyer cannot display full logistics even if a prior tab remained selected',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('buyer-chen');
  const p = h.page('sample-detail'); p.onLoad({id:'sample-1'}); p.data.tab='logistics'; await p.refresh();
  assert.equal(p.data.tab,'archive'); assert.ok(!p.data.tabs.some((t) => t.value === 'logistics'));
  assert.equal(p.data.sample.trackingNo,undefined); assert.equal(p.data.sample.cost,undefined);
  assert.deepEqual(p.data.logs,[]);
  h.api.shipSample = async () => {};
  p.setData({ sample: { ...p.data.sample, status: 'pending', canShip: true }, actionDialog: 'ship' });
  await p.confirmAction();
  assert.ok(p.data.tabs.some(tab => tab.value === p.data.tab));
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
  const {exception} = await h.api.openUnclaimedParcel({carrier:'顺丰速运',trackingNo:'SF-UNKNOWN-PAGE',note:'包裹待认领',assigneeId:'buyer-chen'});
  await h.api.switchUser('buyer-chen');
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
  p.data.form = {...p.data.form,name:'杯子逐件测试',category:['家居生活','杯壶器皿'],spec:'350 mL',supplier:'供应商',quantity:'2',trackingNo:'SF-DRAFT-CLEANUP'};
  // 新增寄样默认未选规格档案：显式选「新建规格档案」才算声明意图
  p.typeChange(pick(p.data.types.length - 1));
  assert.equal(p.data.intent,'createNew');
  globalThis.wx.removeStorageSync = () => {throw new Error('draft locked');};
  let destination; globalThis.wx.redirectTo = (v) => {destination=v.url;};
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

test('detail reopens with the original operation after an uncertain response and forwards its original scope', async () => {
  const h = harness();
  await h.api.getSnapshot();
  await h.api.switchUser('admin');
  h.api.isCloud = true;
  const originalGet = h.api.getSample;
  h.api.getSample = async id => ({ ...(await originalGet(id)), detailScope: 'workspace-admin-scope' });
  const sent = [];
  h.api.openException = async (...args) => {
    sent.push(args);
    if (sent.length === 1) throw new Error('回包丢失');
    return { operationId: args[2] };
  };
  const first = h.page('sample-detail');
  first.onLoad({ id: 'sample-3' });
  await first.refresh();
  await first.sendDetailOperation('openException', ['sample-3', { kind: 'other', note: '核对' }], '异常已登记');
  assert.equal(first.data.retryWrite, true);
  first.onUnload();
  const reopened = h.page('sample-detail');
  reopened.onLoad({ id: 'sample-3' });
  await reopened.refresh();
  assert.equal(reopened.data.retryWrite, true);
  await reopened.retryDetailOperation();
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(sent[1][3], 'workspace-admin-scope');
  assert.equal(reopened.data.retryWrite, false);
  assert.ok(![...h.store.keys()].some(key => key.startsWith('senche.detail.v1:')));
});

// CDPF-25 样品码弹层：打开时才按需取码，失败可重试，迟到回包不得覆盖重试结果
test('the sample code popup fetches the code on demand and retries after a failure',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = h.page('sample-detail'); p.onLoad({id:'sample-1'}); await p.refresh();
  const calls = []; const minted = h.api.getOrCreateSampleQr;
  h.api.getOrCreateSampleQr = async (id) => { calls.push(id); return minted(id); };
  assert.equal(p.data.qrPayload,'');
  const opening = p.openCode();
  assert.equal(p.data.codeVisible,true);
  await opening;
  assert.deepEqual(calls,['sample-1']);
  assert.match(p.data.qrPayload,/^SENCHE:SQ1:[0-9a-f]{32}$/);
  assert.equal(p.data.qrError,''); assert.equal(p.data.qrPending,false);
  // 已经有码就不再请求：入库、出库后重开弹层还是同一张码
  assert.equal((await p.openCode()),undefined);
  assert.deepEqual(calls,['sample-1']);
  // 失败留在弹层里可重试，不影响档案本身
  p.setData({qrPayload:''});
  h.api.getOrCreateSampleQr = async () => { throw new Error('样品码暂时无法生成，请稍后重试'); };
  await p.openCode();
  assert.equal(p.data.qrError,'样品码暂时无法生成，请稍后重试');
  assert.equal(p.data.qrPending,false);
  assert.ok(p.data.sample && p.data.sample.id === 'sample-1');
  h.api.getOrCreateSampleQr = minted;
  await p.retryCode();
  assert.equal(p.data.qrError,'');
  assert.match(p.data.qrPayload,/^SENCHE:SQ1:[0-9a-f]{32}$/);
});

test('a late sample code response cannot overwrite the retried one',async () => {
  const h = harness(); await h.api.getSnapshot(); await h.api.switchUser('admin');
  const p = h.page('sample-detail'); p.onLoad({id:'sample-1'}); await p.refresh();
  const slow = deferred(); const fast = deferred(); const queue = [slow,fast];
  h.api.getOrCreateSampleQr = () => queue.shift().promise;
  const first = p.loadSampleQr(); const second = p.loadSampleQr();
  fast.resolve({payload:'SENCHE:SQ1:' + 'a'.repeat(32)});
  await second;
  slow.resolve({payload:'SENCHE:SQ1:' + 'b'.repeat(32)});
  await first;
  assert.equal(p.data.qrPayload,'SENCHE:SQ1:' + 'a'.repeat(32));
  assert.equal(p.data.qrPending,false);
});

test('detail discards late reads after access loss and dismisses the selling card',async () => {
  const h = harness(); await h.api.switchUser('admin');
  const p = h.page('sample-detail'); p.onLoad({id:'sample-1'}); await p.onShow();
  const previous = await h.api.getSample('sample-1');
  const slow = deferred(); h.api.getSample = () => slow.promise;
  const earlier = p.onShow();
  await p.openCode(); p.openCard();
  h.api.getSample = async () => { throw Object.assign(new Error('成员已停用'), {code:'MEMBERSHIP'}); };
  await p.onShow(); slow.resolve(previous); await earlier;
  assert.equal(p.data.sample,null);
  assert.equal(p.data.error,'成员已停用');
  assert.equal(p.data.codeVisible,false); assert.equal(p.data.cardVisible,false);
  assert.deepEqual(p.data.sellingPoints,[]); assert.deepEqual(p.data.timeline,[]);
  assert.equal(p.data.coverUrl,'');
});

test('library discards late reads after access loss and closes its open sheets',async () => {
  const h = harness(); await h.api.switchUser('admin');
  const p = h.page('samples'); await p.onShow();
  const previous = await h.api.getSnapshot();
  const slow = deferred(); h.api.getSnapshot = () => slow.promise;
  const earlier = p.onShow();
  p.openScan(); p.showLogs(); p.openCategories();
  h.api.getSnapshot = async () => { throw Object.assign(new Error('成员已停用'), {code:'MEMBERSHIP'}); };
  await p.onShow(); slow.resolve(previous); await earlier;
  assert.equal(p.data.accessDenied,true); assert.equal(p.data.error,'成员已停用');
  assert.deepEqual(p.data.filtered,[]); assert.deepEqual(p.data.shelves,[]);
  assert.deepEqual(p.data.myTransit,[]); assert.deepEqual(p.data.pendingReceive,[]);
  assert.equal(p.data.logsVisible,false); assert.equal(p.data.scanVisible,false); assert.equal(p.data.categoryVisible,false);
});

test('an older error does not replace a successful reconnection on either page',async () => {
  const h = harness(); await h.api.switchUser('admin');
  for (const [page, method] of [['samples','getSnapshot'],['sample-detail','getSample']]) {
    const p = h.page(page);
    if (page === 'sample-detail') p.onLoad({id:'sample-1'});
    const read = h.api[method];
    const slow = deferred(); h.api[method] = () => slow.promise;
    const earlier = p.onShow();
    h.api[method] = read; await p.onShow();
    slow.reject(Object.assign(new Error('过期的身份错误'), {code:'IDENTITY'})); await earlier;
    assert.equal(p.data.user.id,'admin');
    assert.equal(p.data.error,'');
  }
  assert.deepEqual(h.notifications,[]);
});

test('a foreground refresh preserves a category being picked until the buyer confirms',async () => {
  const h = harness();
  const p = h.page('samples'); await p.onShow();
  const snapshot = await h.api.getSnapshot();
  const slow = deferred(); h.api.getSnapshot = () => slow.promise;
  const refresh = p.onShow();
  const child = p.data.categoryOptions.findIndex(option => option.path.length === 2);
  p.openCategories(); p.stageCategory(tap(child));
  slow.resolve(snapshot); await refresh;
  assert.equal(p.data.categoryIndex,0);
  assert.equal(p.data.draftCategoryIndex,child);
  p.applyCategory();
  assert.equal(p.data.categoryIndex,child);
});

test('only the current camera scan opens a detail after the buyer dismisses and rescans',async () => {
  const h = harness(); const p = h.page('samples'); await p.onShow();
  const camera = []; const opened = [];
  global.wx.scanCode = options => camera.push(options);
  global.wx.navigateTo = ({url}) => opened.push(url);
  const slow = deferred();
  h.api.resolveCode = code => code === 'old-code' ? slow.promise : Promise.resolve({kind:'sample',sampleId:'sample-4'});
  p.openScan(); p.realScan();
  const first = camera.shift().success({result:'old-code'}); p.closeScan();
  p.openScan(); p.realScan(); await camera.shift().success({result:'new-code'});
  slow.resolve({sampleId:'sample-1'}); await first;
  assert.deepEqual(opened,['/pages/sample-detail/index?id=sample-4']);
});

test('photo viewer opens one group, retaining duplicates and uncategorized legacy photos', () => {
  const { photoSections, previewPhotoGroup } = require('../apps/miniprogram/services/page-utils');
  const sections = photoSections(['a','b','c','d'], ['包装','样品实拍','包装'], ['A','B','C','D']);
  const calls = [];
  global.wx = { previewImage: (o) => calls.push(o) };
  previewPhotoGroup(sections, 2);
  previewPhotoGroup(sections, 3);
  assert.deepEqual(calls, [{ current: 'C', urls: ['A','C'] }, { current: 'D', urls: ['D'] }]);
  assert.deepEqual(sections.find(s => s.name === '未分类图片').rows, [{index:3,src:'D'}]);
});

test('shipment timeline uses original submitter after handover and reports warehouse dispatch without carrier evidence', async () => {
  const h = harness();
  await h.api.switchUser('admin');
  const state = await h.api.getSnapshot();
  const transit = state.samples.find((row) => row.ownerId === 'buyer-lin' && row.status === 'transit');
  await h.api.handoverUser('buyer-lin','buyer-chen');
  const p = h.page('sample-detail');
  p.onLoad({id:transit.id});
  await p.refresh();
  assert.notEqual(p.data.sample.ownerName,p.data.sample.submitterName);
  assert.equal(p.data.tracking,null);
  assert.ok(p.data.timeline.some((row) => row.text.includes(p.data.sample.submitterName)));
  assert.ok(!p.data.timeline.some((row) => row.text.includes(p.data.sample.ownerName) || row.text.includes('已揽收')));
  assert.equal(p.data.timeline.find((row) => row.title === '已寄出').time,transit.shippedAt);
});

test('shipping and archiving confirmations identify the sample and preserve the source list', async () => {
  const h = harness();
  await h.api.switchUser('admin');
  const p = h.page('sample-detail');
  const sample = (await h.api.getSnapshot()).samples.find((row) => row.status === 'pending');
  p.onLoad({id: sample.id});
  await p.refresh();
  await p.ship();
  assert.equal(p.data.actionDialog, 'ship');
  assert.ok(p.data.sample.code && p.data.sample.carrier && p.data.sample.trackingNo);
  p.dismissAction();
  assert.equal((await h.api.getSample(sample.id)).sample.status,'pending');
  let navigatedBack = 0;
  global.wx.navigateBack = () => { navigatedBack++; };
  const originalStack = global.getCurrentPages;
  const source = h.page('samples');
  await source.refresh();
  source.search({detail:{value:sample.name}});
  global.getCurrentPages = () => [source,p];
  try {
    await p.remove();
    assert.equal(p.data.actionDialog, 'archive');
    p.dismissAction();
    assert.equal(navigatedBack,0);
    assert.equal((await h.api.getSample(sample.id)).sample.deleted,false);
    await p.remove();
    await p.confirmAction();
    assert.equal(navigatedBack,1);
    await source.onShow();
    assert.equal(source.data.keyword,sample.name);
    assert.ok(!source.data.filtered.some((row) => row.id === sample.id));
  } finally {
    if (originalStack) global.getCurrentPages = originalStack;
    else delete global.getCurrentPages;
  }
});

test('choosing, canceling and removing a sheet changes only the pending form', async () => {
  const h = harness();
  const p = h.page('sample-form');
  await p.onLoad({});
  let picked = false;
  global.wx.chooseMessageFile = options => {
    assert.deepEqual(options.extension, ['pdf', 'xls', 'xlsx']);
    if (picked) options.fail({ errMsg: 'chooseMessageFile:fail cancel' });
    else options.success({ tempFiles: [{ path: '/tmp/a', name: '产品表.pdf', size: 123 }] });
    picked = true;
  };
  global.wx.getFileSystemManager = () => ({ saveFile: args => args.success({ savedFilePath: '/saved/a' }) });
  await p.chooseSheet();
  assert.deepEqual(p.data.form.sheetChange, { op:'replace', name:'产品表.pdf', path:'/saved/a', visibility:'admin' });
  await p.chooseSheet();
  assert.equal(p.data.form.sheetChange.path, '/saved/a');
  p.removeSheet();
  assert.equal(p.data.form.sheetChange, null);
  assert.equal((await h.api.getSnapshot()).samples.some(s => s.sheet), false);
});

test('editing revalidates on return, preserves permitted edits, and drops revoked originals and late chooser results', async () => {
  const h = harness(); await h.api.switchUser('admin');
  const base = await h.api.getSnapshot();
  const original = await h.api.getSample('sample-1');
  let permit = true;
  const state = () => ({...base,user:{...base.user,sensitiveView:permit}});
  h.api.getSnapshot = async () => state();
  h.api.getSample = async () => ({...original,user:state().user, sample:{...original.sample,
    ...(permit ? {cost:'10.00',contact:'私有联系方式',sheet:{name:'保密原件.pdf',visibility:'admin'}} : {}),
    sensitiveVisible:permit}});
  const page = h.page('sample-form'); await page.onLoad({id:'sample-1'});
  page.input(event(0,'brand','未保存的品牌')); page.input(event(0,'cost','12.50'));
  page.onHide(); assert.equal(page.data.form.sheet,undefined);
  await page.onShow();
  assert.equal(page.data.form.brand,'未保存的品牌'); assert.equal(page.data.form.cost,'12.50');
  assert.equal(page.data.form.sheet.name,'保密原件.pdf');
  page.setData({'form.sheetChange':{op:'replace',path:'/private.pdf',name:'旧选择.pdf',visibility:'public'}});
  const selection = deferred();
  global.wx.chooseMessageFile = options => selection.promise.then(options.success);
  const choosing = page.chooseSheet();
  const previous = deferred(); h.api.getSnapshot = () => previous.promise;
  const staleState = state(); page.onHide(); const earlier = page.onShow();
  page.onHide(); permit = false; h.api.getSnapshot = async () => state();
  await page.onShow();
  previous.resolve(staleState); selection.resolve({tempFiles:[{name:'迟到原件.pdf',path:'/temp',size:20}]});
  await Promise.all([earlier,choosing]);
  assert.equal(page.data.form.brand,'未保存的品牌');
  for (const key of ['cost','contact','sheet','sheetChange']) assert.equal(page.data.form[key],undefined);
  assert.equal(page.suspendedDraft,null); assert.equal(page.data.user.sensitiveView,false);
  const disconnected = Object.assign(new Error('成员已停用'),{code:'MEMBERSHIP'});
  h.api.getSnapshot = async () => { throw disconnected; };
  page.onHide(); await page.onShow();
  assert.equal(page.data.unavailable,true); assert.equal(page.data.form.brand,''); assert.equal(page.data.pending,null);
  page.onHide(); await page.onShow();
  assert.equal(page.data.unavailable,true); assert.equal(page.data.checkingAccess,false);
});

test('details and the workbench conceal old results before network revalidation completes or fails', async () => {
  const h = harness(); await h.api.switchUser('admin');
  const detailPage = h.page('sample-detail'); detailPage.onLoad({id:'sample-1'}); await detailPage.onShow();
  const library = h.page('samples'); await library.onShow();
  detailPage.setData({'sample.cost':'191.13','sample.sensitiveVisible':true,logs:[{detail:'敏感日志'}]});
  library.setData({samples:[{cost:'191.13'}], filtered:[{contact:'联系人'}], logs:[{detail:'敏感日志'}]});
  const previous = deferred(); h.api.getSample = () => previous.promise;
  const stale = detailPage.refresh();
  detailPage.onHide(); library.onHide();
  assert.equal(detailPage.data.sample,null);
  assert.deepEqual(library.data.samples,[]); assert.deepEqual(library.data.filtered,[]); assert.deepEqual(library.data.logs,[]);
  const offline = async () => { throw Object.assign(new Error('网络不可用'),{code:'NETWORK'}); };
  h.api.getSample = offline; h.api.getSnapshot = offline;
  await Promise.all([detailPage.onShow(),library.onShow()]);
  previous.resolve({sample:{cost:'迟到的保密数据'}}); await stale;
  assert.equal(detailPage.data.sample,null); assert.deepEqual(detailPage.data.logs,[]);
  assert.equal(library.data.sensitivePolicy,null); assert.deepEqual(library.data.filtered,[]);
});

test('shelf picker stages by row, keeps drafts after managing, and rejects a removed option on return', async () => {
  const h = harness();
  await h.api.switchUser('admin');
  const p = h.page('sample-receive');
  p.onLoad({});
  await p.onShow();
  const entry = p.data.entries[0];
  assert.ok(entry);
  p.input(event(0,'quantity','1')); p.input(event(0,'note','仍在核对'));
  p.openShelf(tap(0));
  const shelf = await h.api.maintainShelf({operation:'add',name:'临时货架'});
  await p.onShow();
  p.stageShelf(pick(shelf.id));
  assert.equal(p.data.entries[0].shelfId,'');
  p.cancelShelf();
  assert.equal(p.data.entries[0].shelfId,'');
  p.openShelf(tap(0)); p.stageShelf(pick(shelf.id)); p.confirmShelf();
  assert.equal(p.data.entries[0].shelfId,shelf.id);
  await h.api.maintainShelf({operation:'remove',id:shelf.id,previousName:'临时货架'});
  await p.onShow();
  const retained = p.data.entries.find(item => item.id === entry.id);
  assert.equal(retained.shelfId,'');
  assert.equal(retained.quantity,'1');
  assert.equal(retained.note,'仍在核对');
  assert.match(h.notifications.at(-1),/不可用/);
});

test('shelf management refreshes stable tags, restricts buyers and clears retired tags', async () => {
  const h = harness();
  const page = h.page('shelves');
  page.onLoad({});
  await page.onShow();
  assert.match(page.data.error, /仅管理员/);
  page.openAdd();
  assert.equal(page.data.edit, '');
  await h.api.switchUser('admin');
  await page.refresh();
  page.openAdd();
  page.changeName({detail:{value:'标签测试架'}});
  await page.save();
  const shelf = page.data.shelves.find(row => row.name === '标签测试架');
  assert.ok(shelf);
  const target = {currentTarget:{dataset:{id:shelf.id}}};
  page.showCode(target);
  assert.equal(page.data.payload, 'senche://shelf/' + shelf.id);
  await h.api.maintainShelf({operation:'rename', id:shelf.id, previousName:shelf.name, name:'新架名'});
  await page.refresh();
  assert.equal(page.data.tag.name, '新架名');
  assert.equal(page.data.payload, 'senche://shelf/' + shelf.id);
  await h.api.switchUser('buyer-lin');
  const view = h.page('shelves');
  view.onLoad({id:shelf.id});
  await view.onShow();
  assert.equal(view.data.shelf.name, '新架名');
  assert.deepEqual(view.data.shelves, []);
  assert.deepEqual(view.data.rows, []);
  view.openAdd();
  assert.equal(view.data.edit, '');
  await h.api.switchUser('admin');
  await h.api.maintainShelf({operation:'remove', id:shelf.id, previousName:'新架名'});
  await page.refresh();
  assert.equal(page.data.codeVisible, false);
  await view.refresh();
  assert.match(view.data.error, /已删除/);
});

test('receipt exception entry checks role, validates the form, records once and returns to the receipt draft', async () => {
  const h = harness(); let back = 0; global.wx.navigateBack = () => { back++; };
  const buyer = h.page('sample-detail'); buyer.onLoad({ id: 'sample-4', action: 'receiptException' });
  await buyer.onShow(); assert.equal(buyer.data.actionDialog, '');
  await h.api.switchUser('admin');
  const page = h.page('sample-detail'); page.onLoad({ id: 'sample-4', action: 'receiptException' });
  await page.onShow(); assert.equal(page.data.actionDialog, 'exception');
  await page.submitException(); assert.equal(page.data.exceptionDraft.error, '请选择异常类型');
  for (const [key, value] of [['kindIndex', 1], ['note', '外包装破损'], ['assigneeIndex', 0]]) {
    page.changeException({currentTarget:{dataset:{key}}, detail:{value}});
  }
  const before = (await h.api.getSample('sample-4')).sample.stockQuantity;
  await Promise.all([page.submitException(),page.submitException()]);
  const result = await h.api.getSample('sample-4');
  assert.equal(result.sample.stockQuantity,before); assert.equal(result.exceptions.length,1); assert.equal(back,1);
  const reopened = h.page('sample-detail'); reopened.onLoad({id:'sample-4',action:'receiptException'}); await reopened.onShow();
  reopened.dismissAction(); assert.equal(back,2);
  assert.equal((await h.api.getSample('sample-4')).exceptions.length,1);
});

test('the library waits for fresh warehouse access after returning from the native camera', async () => {
  const h = harness();
  const p = h.page('samples');
  await p.onShow();
  const opened = [];
  let camera;
  global.wx.scanCode = options => { camera = options; };
  global.wx.navigateTo = ({ url }) => opened.push(url);
  h.api.resolveCode = async () => ({ kind: 'sample', sampleId: 'sample-4' });
  p.openScan(); p.realScan(); p.onHide();
  await camera.success({ result: 'sample-qr' });
  assert.deepEqual(opened, []);
  await p.onShow();
  assert.deepEqual(opened, ['/pages/sample-detail/index?id=sample-4']);

  p.openScan(); p.realScan(); p.onHide();
  await camera.success({ result: 'sample-qr' });
  h.api.getSnapshot = async () => { throw Object.assign(new Error('手机号白名单已停用'), { code: 'PHONE_NOT_ALLOWED' }); };
  await p.onShow();
  assert.equal(p.data.accessDenied, true);
  assert.deepEqual(opened, ['/pages/sample-detail/index?id=sample-4']);
});

test('presentation details respect external ownership and suppress action hints for internal viewers', async () => {
  const h = harness();
  await h.api.switchUser('admin');
  await h.api.setPresentationMode(true);
  const { payload } = await h.api.getOrCreateSampleQr('sample-2');
  await h.api.switchUser('buyer-lin');
  assert.equal(await h.api.resolveCode(payload), null);
  await assert.rejects(h.api.getOrCreateSampleQr('sample-2'));
  const p = h.page('sample-detail');
  p.onLoad({ id: 'sample-2' });
  await p.refresh();
  assert.equal(p.data.sample, null);
  await h.api.switchUser('buyer-chen');
  for (const hint of [{ action: 'receiptException' }, { saved: 'created' }]) {
    p.onLoad({ id: 'sample-1', ...hint });
    await p.refresh();
    assert.equal(p.data.presentationMode, true);
    assert.equal(p.data.sample.code, 'YP-202611-0001');
    assert.equal(p.data.sample.canEdit, undefined);
    assert.equal(p.data.sample.contact, undefined);
    assert.equal(p.data.codeVisible, false);
    assert.deepEqual(p.data.logs, []);
    assert.deepEqual(p.data.exceptions, []);
  }
});
