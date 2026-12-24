const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { resolveTarget, verifyActualTarget } = require('./target');
const {
  EvidenceStore,
  diffSnapshots,
  registerRunEntities,
  assertRunIdAbsent,
} = require('./evidence');

const root = path.resolve(path.dirname(module.filename), '../..');
const target = resolveTarget(process.env);
const project = path.resolve(process.env.SENCHE_E2E_PROJECT || root);
const appId = String(process.env.SENCHE_E2E_APPID || '').trim();
const ideConfig = String(process.env.SENCHE_E2E_IDE_CONFIG || '').trim();
const ideBinary = process.env.SENCHE_E2E_WECHATIDE || 'wechatide';
const devtoolsApp = process.env.SENCHE_E2E_DEVTOOLS_APP || '/Applications/wechatwebdevtools.app';
const trackingNo = target.runId.replace(/[^A-Za-z0-9]/g, '');
const receiptShelfId = 'shelf-a';
const store = new EvidenceStore(root, target, {
  command: process.argv,
  codeCommit: execute('git', ['rev-parse', 'HEAD']).trim(),
  functionVersion: process.env.SENCHE_E2E_FUNCTION_VERSION || 'unverified',
  project: path.basename(project),
});
const created = [];
const evidence = { runId: target.runId, targetFingerprint: target.fingerprint, createdSampleIds: created, steps: [], cleanup: null };
let devtoolsPid;
let runtimeTarget;
let before;
let preflightPassed = false;
let stepSequence = 0;

function execute(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: options.timeout || 45000, env: options.env || process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}\n${result.stdout || ''}${result.stderr || ''}`);
  return result.stdout;
}

function ide(tool, args = []) {
  if (!ideConfig) throw new Error('缺少 SENCHE_E2E_IDE_CONFIG');
  const output = execute(ideBinary, ['-c', ideConfig, tool, ...args]);
  const start = output.indexOf('{');
  if (start < 0) throw new Error(`${tool} 未返回 JSON`);
  const parsed = JSON.parse(output.slice(start));
  if (!parsed.ok) throw new Error(`${tool}: ${parsed.message || JSON.stringify(parsed)}`);
  return parsed.result;
}

function native(command, ...args) {
  if (!devtoolsPid) throw new Error('开发者工具进程尚未核对');
  return execute('swift', [path.join(root, 'tests/e2e/macos-ui.swift'), command, ...args.map(String)], {
    env: { ...process.env, WECHAT_DEVTOOLS_PID: devtoolsPid },
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const data = (dataPath) => ide('automation_page_action', ['--project', project, '--action', 'getData', '--data-path', dataPath])?.data;
const currentPage = () => ide('automation_runtime_info', ['--project', project, '--action', 'currentPage'])?.currentPage;

async function waitFor(label, read, predicate, timeout = 15000) {
  const started = Date.now();
  let value;
  let lastError = '';
  while (Date.now() - started < timeout) {
    try {
      value = await read();
      if (predicate(value)) return value;
    } catch (error) { lastError = error.message; }
    await sleep(1000);
  }
  throw new Error(`等待超时：${label}，最后读数 ${JSON.stringify(value)}，最后错误 ${lastError}`);
}

function assertPage(expected) {
  const page = currentPage();
  const actual = String(page?.path || page?.route || page || '').split('?')[0].replace(/^\//, '');
  if (actual !== expected.replace(/^\//, '')) throw new Error(`页面身份不符：expected=${expected}, actual=${actual}`);
}

async function nativeDialogClick(dialogText, x, y) {
  await sleep(300);
  native('assert-dialog', dialogText);
  native('click', x, y);
}

async function nativeDialogInput(dialogText, value) {
  await sleep(300);
  native('assert-dialog', dialogText);
  native('clear', value);
}

function readRawDocument() {
  const result = ide('cloud_db_read_doc', [
    '--appid', appId, '--env', target.envId, '--collection-name', target.collection,
    '--query', JSON.stringify({ _id: target.document }), '--limit', '1',
  ]);
  if (!result || !Array.isArray(result.data) || result.data.length !== 1) {
    throw new Error('无法读取已声明的唯一测试目标文档，停止运行');
  }
  return result.data[0];
}

async function checkpoint(step, details = {}) {
  const snapshot = store.writeSnapshot(`step-${String(++stepSequence).padStart(2, '0')}`, readRawDocument());
  const point = { step, revision: snapshot.revision, ...details };
  evidence.steps.push(point);
  store.writeJson('result.json', evidence);
  console.log(JSON.stringify(point));
  return snapshot;
}

async function navigate(url) {
  ide('automation_navigate', ['--project', project, '--action', 'reLaunch', '--url', url]);
  await sleep(1000);
}

async function input(selector, value) {
  ide('automation_element_action', ['--project', project, '--selector', selector, '--action', 'input', '--value', String(value)]);
}

async function tap(selector) {
  ide('automation_element_action', ['--project', project, '--selector', selector, '--action', 'tap']);
  await sleep(300);
}

function change(selector, detail) {
  ide('automation_element_action', ['--project', project, '--selector', selector, '--action', 'trigger', '--type', 'change', '--detail', JSON.stringify(detail)]);
}

function evaluate(fn) {
  const evaluated = ide('automation_evaluate', ['--project', project, '--fn-source', fn]);
  return evaluated?.result?.result ?? evaluated?.result ?? evaluated;
}

function readRuntimeTarget() {
  const fn = `function(){const status=require('services/cloudbase').initialize();const account=wx.getAccountInfoSync();return {...status,appId:account.miniProgram.appId}}`;
  return evaluate(fn);
}

async function cloudCommand(action, args, actualTarget = runtimeTarget) {
  if (!actualTarget) throw new Error('尚未核对运行中小程序的实际调用目标');
  const data = { action, args, sourceSha: actualTarget.sourceSha };
  const fn = `async function(){const r=await wx.cloud.callFunction({name:${JSON.stringify(actualTarget.functionName)},config:{env:${JSON.stringify(actualTarget.envId)}},data:${JSON.stringify(data)}});return r.result}`;
  return evaluate(fn);
}

// 建档必须先显式声明档案意图：选「＋ 新建规格档案」并填写可辨认规格，不能省略选档直接提交
async function chooseNewArchive() {
  const options = await waitFor('规格档案选项', () => data('types'), (rows) => Array.isArray(rows) && rows.length > 1);
  ide('automation_element_action', ['--project', project, '--selector', 'picker[data-field="typeId"]', '--action', 'trigger', '--type', 'change', '--detail', JSON.stringify({ value: options.length - 1 })]);
  await waitFor('建档意图', () => data('intent'), (value) => value === 'createNew');
}

async function createSample(suffix, quantity) {
  const name = `【${target.runId}】合寄${suffix}`;
  await navigate('/pages/sample-form/index');
  await waitFor('建档表单', () => data('form'), (form) => form && Array.isArray(form.category));
  await chooseNewArchive();
  await input('input[data-field="name"]', name);
  await input('input[data-field="spec"]', `E2E-${suffix}-350mL`);
  await input('input[data-field="quantity"]', quantity);
  await input('input[data-field="supplier"]', 'E2E真实云端验收专用');
  await input('input[data-field="trackingNo"]', trackingNo);
  ide('automation_element_action', ['--project', project, '--selector', 'picker[mode="multiSelector"]', '--action', 'trigger', '--type', 'change', '--detail', '{"value":[0,0]}']);
  await waitFor('已选择样品分类', () => data('form.category'), (values) => values?.length === 2 && values.every(Boolean));
  assertPage('/pages/sample-form/index');
  await tap('#submit-sample');
  const sample = await waitFor('建档后详情', () => data('sample'), (value) => value && value.name === name);
  created.push(sample.id);
  await checkpoint(`建档${suffix}`, { sampleId: sample.id, parcelId: sample.parcelId, quantity: sample.quantity, stock: sample.stockQuantity });
  await waitFor('新建样品码已展示', () => data('codeVisible'), (visible) => visible === true);
  await tap('.qr-close');
  await waitFor('样品码弹层关闭', () => data('codeVisible'), (visible) => visible === false);
  return sample;
}

async function shipSample(suffix, id) {
  assertPage('/pages/sample-detail/index');
  if (data('sample.id') !== id) throw new Error('待寄出档案与本轮建档记录不一致');
  await tap('#ship-sample');
  await tap('#confirm-detail-action');
  const sample = await waitFor(`${suffix}寄出`, () => data('sample'), (value) => value?.id === id && value.status === 'transit');
  await checkpoint(`寄出${suffix}`, { sampleId: sample.id, status: sample.status, stock: sample.stockQuantity });
}

async function receive(entries, round) {
  const id = entries.length === 1 ? entries[0].id : '';
  await navigate(`/pages/sample-receive/index${id ? `?id=${encodeURIComponent(id)}` : ''}`);
  assertPage('/pages/sample-receive/index');
  const rows = await waitFor('本轮收货样品', () => data('entries'),
    (list) => Array.isArray(list) && entries.every((entry) => list.some((row) => row.id === entry.id && row.visible)));
  if (!data('shelves').some((shelf) => shelf.id === receiptShelfId)) throw new Error('未找到本轮验收货架');
  for (const entry of entries) {
    const index = rows.findIndex((row) => row.id === entry.id);
    if (!rows[index].checked) change(`#receipt-select-${index}`, { checked: true });
  }
  await tap('#receipt-open');
  await waitFor('收货核验弹层', () => data('dialogVisible'), Boolean);
  for (const entry of entries) {
    const index = rows.findIndex((row) => row.id === entry.id);
    await input(`#receipt-count-${index}`, entry.quantity);
    if (entry.note) change(`#receipt-comment-${index}`, { value: entry.note });
    const shelfIndex = data('shelves').findIndex(row => row.id === receiptShelfId);
    if (shelfIndex < 0) throw new Error('未找到验收货架');
    change(`#receipt-shelf-${index}`, { value: shelfIndex + 1 });
  }
  const selected = data('entries').filter((row) => row.checked);
  if (selected.length !== entries.length || !entries.every((entry) => selected.some((row) =>
    row.id === entry.id && row.visible && Number(row.quantity) === entry.quantity &&
    row.shelfId === receiptShelfId && row.note === (entry.note || '')))) {
    throw new Error('确认前样品、实收量、货架或备注与本轮清单不符');
  }
  await tap('#receipt-confirm');
  await waitFor('收货完成', () => data('phase'), (phase) => phase === 'done');
  await checkpoint(`第${round}轮收货`, { entries: entries.map(({ id: sampleId, quantity, note }) => ({ id: sampleId, quantity, note })) });
}

async function detail(id) {
  await navigate(`/pages/sample-detail/index?id=${encodeURIComponent(id)}`);
  return waitFor('样品详情', () => data('sample'), (sample) => sample && sample.id === id);
}

async function closeException(id) {
  await detail(id);
  const open = data('exceptions').filter((row) => row.sampleId === id && row.kind === 'quantity' && row.status === 'open');
  if (open.length !== 1) throw new Error('未找到本次样品唯一的待结数量差异');
  await tap(`.close-exception[data-id="${open[0].id}"]`);
  await nativeDialogInput('填写实际处理结果', '补收已齐，数量差异已处理');
  await nativeDialogClick('填写实际处理结果', 0.91, 0.53);
  const exceptions = await waitFor('差异结案', () => data('exceptions'), (rows) => rows && rows.length && rows.every((row) => row.status === 'resolved'));
  await checkpoint('差异结案', { sampleId: id, exceptions: exceptions.map((row) => ({ id: row.id, status: row.status, resolution: row.resolution })) });
}

async function dispose(id, groups) {
  await detail(id);
  for (const group of groups) {
    for (const unitId of group.unitIds) await tap(`.menu-row[data-id="${unitId}"]`);
    const selected = data('units').filter((unit) => unit.selected).map((unit) => unit.id);
    if (selected.length !== group.unitIds.length || !group.unitIds.every((unitId) => selected.includes(unitId))) {
      throw new Error('待处置单件与本次选项不一致');
    }
    await tap('#dispose-units');
    const option = { consumed: '消耗', returned: '退样', scrapped: '报废' }[group.action];
    await nativeDialogClick(`处置 ${group.unitIds.length} 件实物`, 0.86, group.action === 'consumed' ? 0.654 : group.action === 'returned' ? 0.703 : 0.752);
    await nativeDialogInput('填写处置原因', `E2E${group.action}验证，仅处理验收实物`);
    await nativeDialogClick('填写处置原因', 0.91, 0.53);
    if (group.action === 'returned') {
      await nativeDialogInput('退样去向', 'E2E验收供应商，测试退样运单');
      await nativeDialogClick('退样去向', 0.91, 0.53);
    }
    await nativeDialogClick('确认处置单件', 0.91, 0.53);
    await waitFor('处置落库', () => data('units'), (units) => units && group.unitIds.every((unitId) => units.find((unit) => unit.id === unitId)?.status === group.action));
    await checkpoint('单件处置', { sampleId: id, action: group.action, option, unitIds: group.unitIds, stock: data('sample.stockQuantity') });
  }
}

async function archiveSample(id) {
  await detail(id);
  await tap('.delete-row');
  await tap('#confirm-detail-action');
  await waitFor('归档完成', () => data('archivedSamples'), (rows) => rows && rows.some((row) => row.id === id && row.deleted));
  await checkpoint('档案归档', { sampleId: id });
}

async function clientDirectRead() {
  const fn = `async function(){try{const r=await wx.cloud.database({env:${JSON.stringify(target.envId)}}).collection(${JSON.stringify(target.collection)}).doc(${JSON.stringify(target.document)}).get();return {read:true,dataPresent:Boolean(r&&r.data)}}catch(e){return {read:false,errCode:e.errCode||e.code||'',errMsg:e.errMsg||e.message||''}}}`;
  return evaluate(fn);
}

async function cleanup() {
  const results = [];
  for (const id of created) {
    try {
      const detailResult = await cloudCommand('getSample', [id]);
      if (!detailResult.ok || !detailResult.data) { results.push({ id, status: 'not-found' }); continue; }
      const stored = detailResult.data.units.filter((unit) => unit.status === 'stored').map((unit) => unit.id);
      if (stored.length) await cloudCommand('disposeUnits', [id, stored, 'scrapped', 'E2E清理', '']);
      if (!detailResult.data.sample.deleted) await cloudCommand('deleteSample', [id]);
      results.push({ id, status: 'disposed-and-archived', disposedUnitIds: stored });
    } catch (error) {
      results.push({ id, status: 'failed', error: error.message });
    }
  }
  evidence.cleanup = results;
}

async function finalDiff() {
  const after = store.writeSnapshot('after', readRawDocument());
  const owned = registerRunEntities(after, { sampleIds: created });
  const diff = diffSnapshots(before, after, owned);
  store.writeJson('snapshot-diff.json', diff);
  evidence.diff = { changes: diff.changes.length, unexpectedChanges: diff.unexpectedChanges.map((row) => row.key) };
  if (diff.unexpectedChanges.length) throw new Error(`发现非本 run 数据变化：${diff.unexpectedChanges.map((row) => row.key).join(', ')}`);
}

function recordInterruption(signal) {
  const exitCode = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 }[signal];
  evidence.interruption = { signal, recordedAt: new Date().toISOString(), automaticCleanup: false };
  try {
    store.writeJson('result.json', evidence);
    store.updateManifest({ interruptedBy: signal });
    store.finish({ status: 'interrupted', exitCode, failure: `收到 ${signal}，运行中断，未执行自动清理` });
  } catch (error) {
    console.error(`中断证据写入失败：${error.message}`);
  }
  process.exit(exitCode);
}

(async () => {
  let failed = null;
  store.start();
  for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.once(signal, recordInterruption);
  try {
    if (!appId) throw new Error('缺少 SENCHE_E2E_APPID');
    if (!devtoolsApp) throw new Error('缺少 SENCHE_E2E_DEVTOOLS_APP');
    if (devtoolsPid === undefined) {
      const escaped = devtoolsApp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pid = spawnSync('pgrep', ['-f', `^${escaped}/Contents/MacOS/Electron( |$)`], { encoding: 'utf8' });
      if (pid.status !== 0) throw new Error('微信开发者工具主进程未运行');
      devtoolsPid = pid.stdout.trim().split('\n')[0];
    }
    const verified = await verifyActualTarget({
      declared: target,
      expectedAppId: appId,
      readRuntimeTarget,
      callGetTarget: (actual) => cloudCommand('getTarget', [], actual),
    });
    runtimeTarget = verified.runtime;
    evidence.runtimeTarget = verified.runtime;
    evidence.serverTarget = verified.server;
    const beforeDocument = readRawDocument();
    assertRunIdAbsent(beforeDocument, target.runId);
    before = store.writeSnapshot('before', beforeDocument);
    store.updateManifest({ startRevision: before.revision });
    evidence.permission = await clientDirectRead();
    preflightPassed = true;
    await checkpoint('隔离目标与运行前基线已核对', { startRevision: before.revision });
    await navigate('/pages/samples/index');
    const a = await createSample('A', 5);
    await shipSample('A', a.id);
    const b = await createSample('B', 2);
    if (a.parcelId !== b.parcelId) throw new Error('同运单未合并为同一包裹');
    await checkpoint('分包合寄', { parcelId: b.parcelId, sampleIds: created });
    await shipSample('B', b.id);
    await receive([{ id: a.id, quantity: 2, note: '首批少收3件' }, { id: b.id, quantity: 1, note: '首批少收1件' }], 1);
    const firstA = await detail(a.id);
    const firstB = await detail(b.id);
    if (firstA.stockQuantity !== 2 || firstA.remainingQuantity !== 3 || firstB.stockQuantity !== 1 || firstB.remainingQuantity !== 1) throw new Error('首批分次收货数量不符');
    await checkpoint('首批库存与差异', { a: { stock: firstA.stockQuantity, remaining: firstA.remainingQuantity }, b: { stock: firstB.stockQuantity, remaining: firstB.remainingQuantity } });
    await receive([{ id: a.id, quantity: 3 }, { id: b.id, quantity: 1 }], 2);
    const fullA = await detail(a.id);
    const fullB = await detail(b.id);
    if (fullA.stockQuantity !== 5 || fullB.stockQuantity !== 2 || fullA.remainingQuantity || fullB.remainingQuantity) throw new Error('补收后数量不符');
    await checkpoint('补收完成', { aUnits: fullA.units.length, bUnits: fullB.units.length });
    await closeException(a.id);
    await closeException(b.id);
    await navigate('/pages/samples/index');
    await tap('.nav-item[data-tab="workbench"]');
    await tap(`.menu-row[data-id="${receiptShelfId}"]`);
    const shelfStock = data('shelves').find((row) => row.id === receiptShelfId)?.stockQuantity;
    const startingStock = before.state.units.filter((unit) => unit.shelfId === receiptShelfId && unit.status === 'stored').length;
    const visible = data('filtered').map((row) => row.id);
    if (shelfStock !== startingStock + 7 || !visible.includes(a.id) || !visible.includes(b.id)) throw new Error('货架查找与在库数量不符');
    await checkpoint('上架与货架查找', { shelf: 'A-01', stock: shelfStock, sampleIds: visible });
    await dispose(a.id, [
      { action: 'consumed', unitIds: [fullA.units[0].id] },
      { action: 'returned', unitIds: [fullA.units[1].id] },
      { action: 'scrapped', unitIds: fullA.units.slice(2).map((unit) => unit.id) },
    ]);
    await dispose(b.id, [{ action: 'scrapped', unitIds: fullB.units.map((unit) => unit.id) }]);
    await archiveSample(a.id);
    await archiveSample(b.id);
    await finalDiff();
    await checkpoint('真实UI链路完成', { nonRunChanges: 0 });
  } catch (error) {
    failed = error;
    evidence.failure = error.message;
    console.error(error.stack || error.message);
  } finally {
    for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.removeListener(signal, recordInterruption);
    if (failed && preflightPassed) {
      try { await cleanup(); await finalDiff(); } catch (error) {
        failed = failed || error;
        evidence.finalDiffFailure = error.message;
      }
    }
    store.writeJson('result.json', evidence);
    store.finish({ status: failed ? 'failed' : 'passed', exitCode: failed ? 1 : 0, failure: failed && failed.message });
    console.log(`EVIDENCE=${store.directory}`);
    if (failed) process.exitCode = 1;
  }
})();
