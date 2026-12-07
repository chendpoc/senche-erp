#!/usr/bin/env node
// Offline demo-data CLI. Nothing here touches a cloud environment unless
// `apply --confirm-write` is called with an approval file that matches the
// target fingerprint; that path currently reports the remaining seam instead
// of pretending to write.
//
//   node scripts/demo/cli.cjs plan
//   node scripts/demo/cli.cjs build --out scripts/demo/.out/seed.json
//   node scripts/demo/cli.cjs verify --payload scripts/demo/.out/seed.json
//   node scripts/demo/cli.cjs apply --seed seed.json --current live.json --identities ids.json --target envId=... --approvals approval.json
//   node scripts/demo/cli.cjs reset-preview --current live.json --seed seed.json
//   node scripts/demo/cli.cjs selftest

const fs = require('node:fs');
const path = require('node:path');
const { buildSeed } = require('./generate.cjs');
const { verify, resetPreview, parsePayload, rebindMembers } = require('./verify.cjs');
const { applyPlan, targetFingerprint } = require('./apply.cjs');
const { IDENTITIES, RUN_ID, SCENARIOS } = require('./manifest.cjs');
const cloudConfig = require('../../apps/miniprogram/config/cloudbase');

const OUT_DIR = path.join(path.dirname(module.filename), '.out');

function parseArgs(argv) {
  const [command = 'plan', ...rest] = argv;
  const flags = {};
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (!token.startsWith('--')) throw new Error(`无法识别的参数：${token}`);
    const key = token.slice(2);
    const next = rest[index + 1];
    if (next === undefined || next.startsWith('--')) flags[key] = true;
    else { flags[key] = next; index += 1; }
  }
  return { command, flags };
}

function readJson(file, label) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`无法读取${label} ${file}：${error.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} ${file} 不是有效 JSON：${error.message}`);
  }
}

function ensureOutDir() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  return OUT_DIR;
}

function targetFromFlags(flags) {
  const pairs = typeof flags.target === 'string' ? flags.target.split(',').filter(Boolean) : [];
  const overrides = {};
  pairs.forEach((pair) => {
    const [key, ...value] = pair.split('=');
    if (!key || !value.length) throw new Error(`目标片段无效：${pair}`);
    overrides[key.trim()] = value.join('=').trim();
  });
  return {
    appId: overrides.appId || cloudConfig.appId,
    envId: overrides.envId || cloudConfig.envId,
    functionName: overrides.functionName || 'sencheWarehouse',
    collection: overrides.collection || 'senche_warehouse',
    document: overrides.document || 'main',
  };
}

function print(report) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

function summarizeReport({ seed, report }) {
  return {
    ok: report.ok,
    runId: seed.demo.runId,
    digest: seed.demo.digest,
    capacity: report.capacity,
    summary: report.summary,
    scenarios: report.six,
    failures: report.checks.filter((c) => !c.ok),
    unsupported: report.unsupported,
  };
}

async function commandPlan(flags) {
  const seed = await buildSeed();
  const report = verify(seed.payload, { ledger: seed.ledger });
  const output = summarizeReport({ seed, report });
  output.scenarioContracts = SCENARIOS.map((s) => ({ key: s.key, title: s.title, covers: s.covers }));
  print(output);
  if (flags.strict !== false && !report.ok) process.exitCode = 1;
}

async function commandBuild(flags) {
  const seed = await buildSeed();
  const report = verify(seed.payload, { ledger: seed.ledger });
  if (!report.ok) {
    print({ ok: false, failures: report.checks.filter((c) => !c.ok) });
    process.exitCode = 1;
    return;
  }
  const out = typeof flags.out === 'string' ? flags.out : path.join(ensureOutDir(), `seed-${RUN_ID}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${seed.payload}\n`);
  fs.writeFileSync(`${out}.ledger.json`, `${JSON.stringify(seed.ledger, null, 2)}\n`);
  print({ ok: true, out, ledger: `${out}.ledger.json`, capacity: report.capacity, summary: report.summary });
}

function commandVerify(flags) {
  if (typeof flags.payload !== 'string') throw new Error('verify 需要 --payload <file>');
  const text = fs.readFileSync(flags.payload, 'utf8');
  const ledger = typeof flags.ledger === 'string' ? readJson(flags.ledger, '生成记录') : undefined;
  const report = verify(text, { ledger });
  print({ ok: report.ok, capacity: report.capacity, summary: report.summary, six: report.six, checks: report.checks });
  if (!report.ok) process.exitCode = 1;
}

function commandApply(flags) {
  if (typeof flags.seed !== 'string') throw new Error('apply 需要 --seed <file>');
  if (typeof flags.current !== 'string') throw new Error('apply 需要 --current <file>（云端当前文档快照）');
  if (typeof flags.identities !== 'string') throw new Error('apply 需要 --identities <file>（本地、不入库的真实账号映射）');
  const report = applyPlan({
    seedText: fs.readFileSync(flags.seed, 'utf8'),
    currentText: fs.readFileSync(flags.current, 'utf8'),
    identities: readJson(flags.identities, '身份映射'),
    approvals: typeof flags.approvals === 'string' ? readJson(flags.approvals, '授权文件') : null,
    target: targetFromFlags(flags),
    write: flags['confirm-write'] === true,
  });
  print(report);
  if (report.status !== 'dry-run' && report.status !== 'no-op') process.exitCode = 1;
}

function commandResetPreview(flags) {
  if (typeof flags.current !== 'string' || typeof flags.seed !== 'string') throw new Error('reset-preview 需要 --current <file> --seed <file>');
  const report = resetPreview({
    currentText: fs.readFileSync(flags.current, 'utf8'),
    seedText: fs.readFileSync(flags.seed, 'utf8'),
  });
  print(report);
  if (!report.allowed) process.exitCode = 1;
}

// Local, offline proof of the properties the demo data package must hold.
async function commandSelftest() {
  const results = [];
  const check = (name, run) => {
    try {
      const detail = run();
      results.push({ name, ok: true, detail });
    } catch (error) {
      results.push({ name, ok: false, error: error.message });
    }
  };
  const assert = (value, message) => { if (!value) throw new Error(message); };

  const first = await buildSeed();
  const second = await buildSeed();
  const report = verify(first.payload, { ledger: first.ledger });
  const identities = Object.fromEntries(Object.entries(IDENTITIES).map(([slot, openId]) => [slot, `real-${openId}-account`]));
  const target = { appId: cloudConfig.appId, envId: cloudConfig.envId, functionName: 'sencheWarehouse', collection: 'senche_warehouse', document: 'main' };

  check('同一版本重复生成字节一致', () => {
    assert(first.payload === second.payload, '两次生成的 payload 不一致');
    return { bytes: Buffer.byteLength(first.payload, 'utf8'), ticks: first.ticks };
  });
  check('种子通过全部契约与容量校验', () => {
    assert(report.ok, `失败项：${report.checks.filter((c) => !c.ok).map((c) => c.name).join('、')}`);
    return { checks: report.checks.length, percentOfLimit: report.capacity.percentOfLimit };
  });
  check('同版本同成员重复导入为 no-op', () => {
    // 真实导入会把成员键重绑定到真实账号；目标已是该结果时必须零变更。
    const bound = rebindMembers(first.payload, identities);
    const currentText = JSON.stringify({ _id: 'main', revision: 9, payload: bound });
    const plan = applyPlan({ seedText: first.payload, currentText, identities, target, write: false });
    assert(plan.status === 'no-op', `重复导入状态为 ${plan.status}：${(plan.reasons || []).join('、')}`);
    assert(plan.mutations.samples.added === 0 && plan.mutations.samples.removed === 0, '重复导入仍产生样品变更');
    return { status: plan.status, mutations: plan.mutations.samples };
  });
  check('未经授权目标拒绝写入并给出审核包', () => {
    const current = JSON.parse(rebindMembers(first.payload, identities));
    current.state.samples[0].description = '彩排已修改';
    const params = { seedText: first.payload, currentText: JSON.stringify(current), identities, target, write: true };
    const plan = applyPlan(params);
    assert(plan.status === 'authorization-required' && plan.reviewPackage, `状态为 ${plan.status}`);
    const approvals = { fingerprint: targetFingerprint(target), runIds: [RUN_ID], expiresAt: 'invalid' };
    const invalidExpiry = applyPlan({ ...params, approvals });
    assert(invalidExpiry.status === 'authorization-required', '无效授权时间被接受');
    const staleSeed = applyPlan({ ...params, seedText: JSON.stringify(current) });
    assert(staleSeed.status === 'refused', '摘要与内容不一致的种子被接受');
    return { status: plan.status, invalidExpiry: invalidExpiry.status, staleSeed: staleSeed.status };
  });
  check('无 demo 标识的文档拒绝重置', () => {
    const current = parsePayload(first.payload, '种子 payload');
    delete current.demo;
    const preview = resetPreview({ currentText: JSON.stringify(current), seedText: first.payload });
    assert(preview.allowed === false, '缺少 demo 标识仍允许重置');
    return preview.reasons;
  });
  check('含非本批样品的文档拒绝自动重置', () => {
    const current = parsePayload(first.payload, '种子 payload');
    current.state.samples.push({ ...current.state.samples[0], id: 'sample-foreign' });
    const preview = resetPreview({ currentText: JSON.stringify(current), seedText: first.payload });
    assert(preview.allowed === false, '含外部样品仍允许重置');
    return preview.reasons;
  });
  check('恢复种子会移除审计时拒绝重置', () => {
    const current = parsePayload(first.payload, '种子 payload');
    current.state.logs.push({ ...current.state.logs[0], id: 'log-rehearsal' });
    const preview = resetPreview({ currentText: JSON.stringify(current), seedText: first.payload });
    assert(!preview.allowed, '恢复种子会移除彩排审计但仍允许重置');
    return preview.reasons;
  });
  check('同批文档允许恢复固定快照且保留审计', () => {
    const preview = resetPreview({ currentText: first.payload, seedText: first.payload });
    assert(preview.allowed === true, `拒绝原因：${preview.reasons.join('、')}`);
    assert(preview.keepsAudit === true && preview.backupRequired === true, '重置未声明保留审计或备份');
    return { mode: preview.mode, before: preview.before, after: preview.after };
  });
  check('未登记身份的重复建档命令幂等', () => {
    // generate 内使用固定操作号；此处核对固定命令号只落一条回执记录。
    const state = parsePayload(first.payload, '种子 payload').state;
    const keys = Object.keys(state.commands);
    assert(keys.length === state.receipts.length, `命令记录 ${keys.length} 与回执 ${state.receipts.length} 不一致`);
    assert(new Set(keys).size === keys.length, '命令号重复');
    return { commands: keys.length };
  });
  check('种子按历史样品生成，样品码留给服务端按需补发', () => {
    // 离线种子不含码映射：两次生成才逐字节一致，演示/彩排也走真实的「历史补码」路径。
    // 若将来把固定令牌注入种子，这一项会直接失败。
    const seed = parsePayload(first.payload, '种子 payload');
    assert(!Object.hasOwn(seed, 'sampleQrTokens'), '种子带有样品码映射，会破坏两次生成的字节一致性');
    return { samples: seed.state.samples.length, sampleQrTokens: 0 };
  });

  const ok = results.every((r) => r.ok);
  print({ ok, results });
  if (!ok) process.exitCode = 1;
}

async function main(argv) {
  const { command, flags } = parseArgs(argv);
  const commands = {
    plan: commandPlan,
    build: commandBuild,
    verify: commandVerify,
    apply: commandApply,
    'reset-preview': commandResetPreview,
    selftest: commandSelftest,
  };
  const run = commands[command];
  if (!run) throw new Error(`未知命令：${command}（可用：${Object.keys(commands).join('、')}）`);
  await run(flags);
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
