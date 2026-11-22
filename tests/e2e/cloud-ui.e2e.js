const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const project = path.resolve(process.env.SENCHE_E2E_PROJECT || root);
const appId = process.env.SENCHE_E2E_APPID || 'wxdbd4937796c689f8';
const envId = process.env.SENCHE_E2E_ENV || 'cloud1-d1gwqdgc1e2160a77';
const runId = process.env.SENCHE_E2E_RUN_ID || `E2E-${new Date().toISOString().replace(/[-:TZ]/g, '').slice(0, 13)}`;
const trackingNo = runId.replace(/[^A-Za-z0-9]/g, '');
const pid = spawnSync('pgrep', ['-f', '^/Applications/wechatwebdevtools.app/Contents/MacOS/Electron( |$)'], { encoding: 'utf8' });
if (pid.status !== 0) throw new Error('微信开发者工具主进程未运行');
const devtoolsPid = pid.stdout.trim().split('\n')[0];
const evidence = { runId, appId, envId, project: path.basename(project), steps: [], cleanup: null };
const created = [];

function execute(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: options.timeout || 45000, env: options.env || process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}\n${result.stdout || ''}${result.stderr || ''}`);
  return result.stdout;
}

function ide(tool, args = []) {
  const output = execute('wechatide', ['-c', 'Kimi', tool, ...args]);
  const start = output.indexOf('{');
  if (start < 0) return null;
  const parsed = JSON.parse(output.slice(start));
  if (!parsed.ok) throw new Error(`${tool}: ${parsed.message || JSON.stringify(parsed)}`);
  return parsed.result;
}

function native(command, ...args) {
  return execute('swift', [path.join(root, 'tests/e2e/macos-ui.swift'), command, ...args.map(String)], {
    env: { ...process.env, WECHAT_DEVTOOLS_PID: devtoolsPid },
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const data = (path) => ide('automation_page_action', ['--project', project, '--action', 'getData', '--data-path', path])?.data;
const currentPage = () => ide('automation_runtime_info', ['--project', project, '--action', 'currentPage'])?.currentPage;

async function waitFor(label, read, predicate, timeout = 15000) {
  const started = Date.now();
  let value;
  while (Date.now() - started < timeout) {
    try {
      value = await read();
      if (predicate(value)) return value;
    } catch (_) {}
    await sleep(1000);
  }
  throw new Error(`等待超时：${label}，最后读数 ${JSON.stringify(value)}`);
}

function revision() {
  return ide('cloud_db_read_doc', [
    '--appid', appId, '--env', envId, '--collection-name', 'senche_warehouse',
    '--query', '{"_id":"main"}', '--projection', '{"_id":1,"revision":1}', '--limit', '1',
  ])?.data[0].revision;
}

function checkpoint(step, details = {}) {
  const point = { step, revision: revision(), ...details };
  evidence.steps.push(point);
  console.log(JSON.stringify(point));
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

async function createSample(suffix, quantity) {
  const name = `【${runId}】合寄${suffix}`;
  await navigate('/pages/sample-form/index');
  await waitFor('建档表单', () => data('form'), (form) => form && Array.isArray(form.category));
  await input('input[data-field="name"]', name);
  await input('input[data-field="quantity"]', quantity);
  await input('input[data-field="supplier"]', 'E2E真实云端验收专用');
  await input('input[data-field="trackingNo"]', trackingNo);
  ide('automation_element_action', ['--project', project, '--selector', 'picker[mode="multiSelector"]', '--action', 'trigger', '--type', 'change', '--detail', '{"value":[0,0]}']);
  native('click', 0.90, 0.78);
  const sample = await waitFor('建档后详情', () => data('sample'), (sample) => sample && sample.name === name);
  created.push(sample.id);
  checkpoint(`建档${suffix}`, { sampleId: sample.id, parcelId: sample.parcelId, quantity: sample.quantity, stock: sample.stockQuantity });
  return sample;
}

async function shipSample(suffix) {
  native('click', 0.90, 0.78);
  await sleep(1000);
  native('click', 0.91, 0.53);
  const sample = await waitFor(`${suffix}寄出`, () => data('sample'), (sample) => sample && sample.status === 'transit');
  checkpoint(`寄出${suffix}`, { sampleId: sample.id, status: sample.status, stock: sample.stockQuantity });
}

async function receive(entries, round) {
  const id = entries.length === 1 ? entries[0].id : '';
  await navigate(`/pages/sample-receive/index${id ? `?id=${id}` : ''}`);
  await waitFor('收货表单', () => data('entries'), (rows) => Array.isArray(rows) && rows.length >= entries.length);
  for (const entry of entries) {
    const index = entry.index;
    await input(`input[data-index="${index}"][data-field="quantity"]`, entry.quantity);
    if (entry.note) await input(`input[data-index="${index}"][data-field="note"]`, entry.note);
  }
  native('click', 0.91, 0.78);
  await sleep(1000);
  native('click', 0.91, 0.53);
  await waitFor('收货完成', () => data('finished'), Boolean);
  checkpoint(`第${round}轮收货`, { entries: entries.map(({ id, quantity, note }) => ({ id, quantity, note })) });
}

async function detail(id) {
  await navigate(`/pages/sample-detail/index?id=${encodeURIComponent(id)}`);
  return waitFor('样品详情', () => data('sample'), (sample) => sample && sample.id === id);
}

async function closeException(id) {
  await detail(id);
  ide('automation_viewport_action', ['--project', project, '--action', 'pageScrollTo', '--scroll-top', '420']);
  native('click', 0.823, 0.488);
  await sleep(1000);
  native('click', 0.55, 0.29);
  native('clear', '补收已齐，数量差异已处理');
  native('click', 0.91, 0.53);
  const exceptions = await waitFor('差异结案', () => data('exceptions'), (rows) => rows && rows.length && rows.every((row) => row.status === 'resolved'));
  checkpoint('差异结案', { sampleId: id, exceptions: exceptions.map((row) => ({ id: row.id, status: row.status, resolution: row.resolution })) });
}

async function dispose(id, groups) {
  await detail(id);
  ide('automation_viewport_action', ['--project', project, '--action', 'pageScrollTo', '--scroll-top', '420']);
  for (const group of groups) {
    for (const unitId of group.unitIds) await tap(`.menu-row[data-id="${unitId}"]`);
    native('click', 0.84, 0.333);
    await sleep(1000);
    native('click', 0.86, group.action === 'consumed' ? 0.654 : group.action === 'returned' ? 0.703 : 0.752);
    await sleep(1000);
    native('click', 0.55, 0.29);
    native('clear', `E2E${group.action}验证，仅处理验收实物`);
    native('click', 0.91, 0.53);
    if (group.action === 'returned') {
      await sleep(1000);
      native('click', 0.55, 0.29);
      native('clear', 'E2E验收供应商，测试退样运单');
      native('click', 0.91, 0.53);
    }
    await sleep(1000);
    native('click', 0.91, 0.53);
    await waitFor('处置落库', () => data('units'), (units) => units && group.unitIds.every((unitId) => units.find((unit) => unit.id === unitId)?.status === group.action));
    checkpoint('单件处置', { sampleId: id, action: group.action, unitIds: group.unitIds, stock: data('sample.stockQuantity') });
  }
}

async function archiveSample(id) {
  await detail(id);
  await tap('.delete-row');
  await sleep(1000);
  native('click', 0.91, 0.54);
  await waitFor('归档完成', () => data('archivedSamples'), (rows) => rows && rows.some((row) => row.id === id && row.deleted));
  checkpoint('档案归档', { sampleId: id });
}

async function cloudCommand(action, args) {
  const fn = `async function(){const r=await wx.cloud.callFunction({name:'sencheWarehouse',config:{env:'${envId}'},data:{action:'${action}',args:${JSON.stringify(args)}}});return r.result}`;
  return ide('automation_evaluate', ['--project', project, '--fn-source', fn])?.result.result;
}

async function cleanup() {
  for (const id of created) {
    try {
      const detail = await cloudCommand('getSample', [id]);
      if (!detail.ok || !detail.data) continue;
      const stored = detail.data.units.filter((unit) => unit.status === 'stored').map((unit) => unit.id);
      if (stored.length) await cloudCommand('disposeUnits', [id, stored, 'scrapped', 'E2E清理', '']);
      if (!detail.data.sample.deleted) await cloudCommand('deleteSample', [id]);
    } catch (error) {
      evidence.cleanup = { error: error.message };
    }
  }
}

(async () => {
  let failed = null;
  try {
    await navigate('/pages/samples/index');
    await waitFor('基线空仓', () => data('counts'), (value) => value && value.total === 0 && value.stock === 0);
    checkpoint('测试前基线', { counts: data('counts') });
    const a = await createSample('A', 5);
    await shipSample('A');
    const b = await createSample('B', 2);
    if (a.parcelId !== b.parcelId) throw new Error('同运单未合并为同一包裹');
    checkpoint('分包合寄', { parcelId: b.parcelId, sampleIds: created });
    await shipSample('B');
    await receive([{ id: a.id, index: 0, quantity: 2, note: '首批少收3件' }, { id: b.id, index: 1, quantity: 1, note: '首批少收1件' }], 1);
    const firstA = await detail(a.id);
    const firstB = await detail(b.id);
    if (firstA.stockQuantity !== 2 || firstA.remainingQuantity !== 3 || firstB.stockQuantity !== 1 || firstB.remainingQuantity !== 1) throw new Error('首批分次收货数量不符');
    checkpoint('首批库存与差异', { a: { stock: firstA.stockQuantity, remaining: firstA.remainingQuantity, exceptions: firstA.exceptions.length }, b: { stock: firstB.stockQuantity, remaining: firstB.remainingQuantity, exceptions: firstB.exceptions.length } });
    await receive([{ id: a.id, index: 0, quantity: 3 }, { id: b.id, index: 1, quantity: 1 }], 2);
    const fullA = await detail(a.id);
    const fullB = await detail(b.id);
    if (fullA.stockQuantity !== 5 || fullB.stockQuantity !== 2 || fullA.remainingQuantity || fullB.remainingQuantity) throw new Error('补收后数量不符');
    checkpoint('补收完成', { aUnits: fullA.units.length, bUnits: fullB.units.length, receipts: [fullA.receipts.length, fullB.receipts.length] });
    await closeException(a.id);
    await closeException(b.id);
    await navigate('/pages/samples/index');
    await tap('.nav-item[data-tab="workbench"]');
    await tap('.menu-row[data-id="shelf-a"]');
    const shelfStock = data('shelves[0].stockQuantity');
    const visible = data('filtered').map((row) => row.id);
    if (shelfStock !== 7 || !visible.includes(a.id) || !visible.includes(b.id)) throw new Error('货架查找与在库数量不符');
    checkpoint('上架与货架查找', { shelf: 'A-01', stock: shelfStock, sampleIds: visible });
    await dispose(a.id, [
      { action: 'consumed', unitIds: [fullA.units[0].id] },
      { action: 'returned', unitIds: [fullA.units[1].id] },
      { action: 'scrapped', unitIds: fullA.units.slice(2).map((unit) => unit.id) },
    ]);
    await dispose(b.id, [{ action: 'scrapped', unitIds: fullB.units.map((unit) => unit.id) }]);
    await archiveSample(a.id);
    await archiveSample(b.id);
    await navigate('/pages/samples/index');
    const counts = await waitFor('清理后零在用零库存', () => data('counts'), (value) => value && value.total === 0 && value.stock === 0);
    checkpoint('真实UI链路完成', { counts });
  } catch (error) {
    failed = error;
    evidence.failure = error.message;
    console.error(error.stack || error.message);
  } finally {
    if (failed) await cleanup();
    const file = path.join(root, '.cloudbase', `${runId}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(evidence, null, 2));
    console.log(`EVIDENCE=${file}`);
    if (failed) process.exitCode = 1;
  }
})();
