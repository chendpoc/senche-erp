#!/usr/bin/env node
// Formal seed-import rehearsal. Runs against a whole-tree snapshot of the pinned
// commit, never against this branch's copy of the demo scripts, so the rehearsal
// exercises the exact guard/generator that the integration branch fixed:
//
//   node scripts/demo/rehearse.cjs [--sha <sha>] [--out <file>] [--refresh]
//
// Offline: no network, no credentials, no cloud SDK. "Writing" happens only in the
// in-memory simulated demo document below, which models the two guarantees the
// future import writer must provide (revision compare-and-swap, read-back).
// Expected numbers and the digest are contract values for the pinned SHA; when the
// data package changes on purpose, update EXPECTED together with the doc.

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const OUT_ROOT = path.join(__dirname, '.out');
const PINNED_SHA = 'a0e5c7066f22bad047ef46738bdf43ea1296af1c';

// Contract of the pinned data package (docs/demo-seed-import-rehearsal.md).
const EXPECTED = {
  digest: '8707f80033b0845c50df801361358504bd4a9ff7c7a8bda3bdfd572cfac9b74d',
  bytes: 46863,
  summary: {
    users: 4, activeUsers: 3, admins: 1, buyers: 2,
    shelves: 3, types: 8, parcels: 9,
    samples: 8, activeSamples: 7, archivedSamples: 1,
    receipts: 7, arrivals: 1, units: 19,
    unitStatus: { stored: 16, consumed: 1, returned: 1, scrapped: 1 },
    stock: 16, exceptions: 6, openExceptions: 3, resolvedExceptions: 3,
    logs: 43, commands: 7,
  },
};

// Authorized isolated demo target (docs/demo-cloud-release.md). The shared target
// is listed only so the rehearsal can prove the two fingerprints and guards differ.
const DEMO_TARGET = {
  appId: 'wxdbd4937796c689f8',
  envId: 'cloud1-d1gwqdgc1e2160a77',
  functionName: 'sencheWarehouseDemo',
  collection: 'senche_demo_warehouse',
  document: 'demo-20261123',
};
const SHARED_TARGET = {
  appId: 'wxdbd4937796c689f8',
  envId: 'cloud1-d1gwqdgc1e2160a77',
  functionName: 'sencheWarehouse',
  collection: 'senche_warehouse',
  document: 'main',
};
const IMAGE_DIRECTORY = 'senche-demo/20261123/';

// Simulated identity slots. Not real accounts and never written anywhere; apply
// only hashes them into member keys, exactly like the real import does.
const SIM_IDENTITIES = {
  admin: 'sim-openid-admin-0001',
  buyerA: 'sim-openid-buyer-a-001',
  buyerB: 'sim-openid-buyer-b-001',
  disabled: 'sim-openid-disabled-01',
  outsider: 'sim-openid-outsider-01',
};

const ISOLATION = {
  functionName: DEMO_TARGET.functionName,
  collection: DEMO_TARGET.collection,
  documentPrefix: 'demo-',
};

function parseArgs(argv) {
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) throw new Error(`无法识别的参数：${token}`);
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) flags[key] = true;
    else { flags[key] = next; index += 1; }
  }
  return flags;
}

function git(args, options = {}) {
  return execFileSync('git', args, { cwd: REPO_ROOT, maxBuffer: 1 << 28, ...options });
}

// Extract the pinned commit into a scratch tree. `git archive` is the only source,
// so the rehearsal cannot accidentally read this branch's demo scripts instead.
function extractPinned(sha, { refresh }) {
  const dir = path.join(OUT_ROOT, `pinned-${sha.slice(0, 12)}`);
  const marker = path.join(dir, 'scripts', 'demo', 'manifest.cjs');
  if (!refresh && fs.existsSync(marker)) return dir;
  try {
    git(['cat-file', '-e', `${sha}^{commit}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const detail = String(error.stderr || error.message).trim();
    throw new Error(`固定 SHA ${sha} 在本地对象库中不可用（${detail}）。先 git fetch origin，或用 --sha 指定已存在的提交；不得改用其他基线冒充。`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const tar = git(['archive', '--format=tar', sha]);
  execFileSync('tar', ['-xf', '-', '-C', dir], { input: tar, maxBuffer: 1 << 28 });
  return dir;
}

function loadPinned(treeDir) {
  const demoDir = path.join(treeDir, 'scripts', 'demo');
  const load = (name) => require(path.join(demoDir, name));
  return {
    demoDir,
    generate: load('generate.cjs'),
    apply: load('apply.cjs'),
    verify: load('verify.cjs'),
    manifest: load('manifest.cjs'),
  };
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} 不是有效 JSON：${error.message}`);
  }
}

function readJsonFile(file, label) {
  try {
    return parseJson(fs.readFileSync(file, 'utf8'), label);
  } catch (error) {
    throw new Error(`无法读取${label} ${file}：${error.message}`);
  }
}

const digestOf = (payloadText, verify) => createHash('sha256')
  .update(JSON.stringify(verify.parsePayload(payloadText, 'payload').state)).digest('hex');

function targetIsolation(target) {
  const reasons = [];
  if (target.functionName !== ISOLATION.functionName) reasons.push(`函数名应为 ${ISOLATION.functionName}，实际 ${target.functionName}`);
  if (target.collection !== ISOLATION.collection) reasons.push(`集合应为 ${ISOLATION.collection}，实际 ${target.collection}`);
  if (!String(target.document || '').startsWith(ISOLATION.documentPrefix)) reasons.push(`文档应以 ${ISOLATION.documentPrefix} 开头，实际 ${target.document}`);
  return { isolated: reasons.length === 0, reasons };
}

// Pre-write admission for the real import. The rehearsal judges every simulated
// write with this function, so the doc and the code cannot drift apart.
function writeGate({ target, planRevision, currentRevision, planDigest, currentDigest, capacity, approvals, runId, now }) {
  const reasons = [];
  const isolation = targetIsolation(target);
  if (!isolation.isolated) reasons.push(`目标不是隔离演示目标：${isolation.reasons.join('；')}`);
  if (!Number.isSafeInteger(planRevision) || planRevision !== currentRevision) {
    reasons.push(`预检之后文档版本已变化：预检基于 revision ${planRevision}，实际 ${currentRevision}`);
  }
  if (planDigest !== currentDigest) reasons.push('预检所读快照的 payload 摘要与写入前不一致');
  if (!capacity?.withinGate) reasons.push('数据包超出 384 KiB 的 75% 准入线');
  if (approvals) {
    if (approvals.fingerprint !== capacity?.fingerprint) reasons.push('授权文件的目标指纹与本次写入目标不一致');
    if (!Array.isArray(approvals.runIds) || !approvals.runIds.includes(runId)) reasons.push('授权文件未覆盖本次 runId');
    const expiry = Date.parse(approvals.expiresAt);
    if (!Number.isFinite(expiry) || expiry <= now) reasons.push('授权文件到期时间无效或已过期');
  } else reasons.push('缺少授权文件');
  return { allowed: reasons.length === 0, reasons };
}

// Simulated isolated demo document: the only place this rehearsal "writes".
function createSimulatedTarget({ document, revision, payloadText, label }) {
  let doc = { _id: document, revision, payload: payloadText };
  const history = [];
  return {
    label,
    snapshot: () => ({ _id: doc._id, revision: doc.revision, payload: doc.payload }),
    snapshotText: () => JSON.stringify({ _id: doc._id, revision: doc.revision, payload: doc.payload }),
    revision: () => doc.revision,
    payloadText: () => doc.payload,
    writeHistory: () => history.slice(),
    // Same contract the real writer must offer: refuse unless the caller states the
    // revision it planned against, and bump exactly one revision on success.
    replace({ expectRevision, payloadText: next, actor }) {
      if (!Number.isSafeInteger(expectRevision)) {
        return { ok: false, status: 'refused', reasons: ['写入必须声明期望 revision'] };
      }
      if (expectRevision !== doc.revision) {
        return { ok: false, status: 'revision-conflict', reason: `期望 revision ${expectRevision}，实际 ${doc.revision}`, actualRevision: doc.revision };
      }
      const from = doc.revision;
      doc = { _id: doc._id, revision: from + 1, payload: next };
      history.push({ actor, from, to: doc.revision });
      return { ok: true, status: 'written', from, to: doc.revision };
    },
    // A second session (for example the two-account smoke test) writing the same
    // dedicated document in between the pre-check and the import.
    writeFromOtherSession({ payloadText: next, actor }) {
      const from = doc.revision;
      doc = { _id: doc._id, revision: from + 1, payload: next };
      history.push({ actor, from, to: doc.revision });
      return doc.revision;
    },
  };
}

function main(flags, sha) {
  const treeDir = extractPinned(sha, { refresh: flags.refresh === true });
  const modules = loadPinned(treeDir);
  const { apply, verify, manifest, generate } = modules;
  const runId = manifest.RUN_ID;

  const checks = [];
  const add = (name, expected, actual) => checks.push({ name, expected, actual, ok: isDeepStrictEqual(expected, actual) });
  const fail = (name, detail) => checks.push({ name, expected: true, actual: detail, ok: false });
  const gaps = [];

  return generate.buildSeed().then((seed) => {
    const seedText = seed.payload;
    const seedData = verify.parsePayload(seedText, '种子 payload');
    const seedDigest = seedData.demo?.digest;
    const report = verify.verify(verify.rebindMembers(seedText, SIM_IDENTITIES));
    const bound = verify.rebindMembers(seedText, SIM_IDENTITIES);

    // ---- 1. 固定 SHA、目标与数据包契约 ----
    const pinnedTargetFile = path.join(treeDir, 'config', 'demo-target.json');
    if (fs.existsSync(pinnedTargetFile)) {
      const pinnedTarget = readJsonFile(pinnedTargetFile, '固定 SHA 的演示目标配置');
      add('固定 SHA 的演示目标与预演目标一致', {
        appId: DEMO_TARGET.appId, envId: DEMO_TARGET.envId, functionName: DEMO_TARGET.functionName,
        collection: DEMO_TARGET.collection, document: DEMO_TARGET.document, imageDirectory: IMAGE_DIRECTORY,
      }, {
        appId: pinnedTarget.appId, envId: pinnedTarget.envId, functionName: pinnedTarget.functionName,
        collection: pinnedTarget.collection, document: pinnedTarget.document, imageDirectory: pinnedTarget.imageDirectory,
      });
    } else {
      gaps.push({ key: 'target-config', detail: `固定 SHA 缺少 config/demo-target.json，预演目标按 ${DEMO_TARGET.functionName}/${DEMO_TARGET.collection}/${DEMO_TARGET.document} 手工声明` });
    }

    add('数据包摘要', EXPECTED.digest, seedDigest);
    add('数据包字节数', EXPECTED.bytes, report.capacity.total);
    add('数据包通过固定 SHA 的全部契约校验', { ok: true, failed: [] }, { ok: report.ok, failed: report.checks.filter((c) => !c.ok).map((c) => c.name) });
    add('数据包在 384 KiB 的 75% 准入线内', true, report.capacity.withinGate);
    add('样品 / 单件 / 日志 / 异常 / 回执 / 补到 数量', EXPECTED.summary, report.summary);
    add('种子 payload 自带的 demo 标识与状态摘要一致', true, seedData.demo?.runId === runId && seedDigest === report.demo?.digest);
    const totalReceipts = seedData.state.receipts.reduce((n, r) => n + Number(r.quantity), 0);
    const totalArrivals = (seedData.state.arrivals || []).reduce((n, r) => n + Number(r.quantity), 0);
    add('单件数等于常规实收＋结案后补到', seedData.state.units.length, totalReceipts + totalArrivals);
    add('每条寄样都有追溯日志', 0, seedData.state.samples.filter((s) => !seedData.state.logs.some((l) => l.sampleId === s.id)).length);

    // ---- 2. 隔离演示目标 ----
    const demoFingerprint = apply.targetFingerprint(DEMO_TARGET);
    const sharedFingerprint = apply.targetFingerprint(SHARED_TARGET);
    add('隔离目标与共享目标的指纹不同', true, demoFingerprint !== sharedFingerprint);
    add('隔离目标通过目标隔离守卫', { isolated: true, reasons: [] }, targetIsolation(DEMO_TARGET));
    [['共享集合', SHARED_TARGET], ['共享文档名', { ...DEMO_TARGET, document: 'main' }], ['共享函数', { ...DEMO_TARGET, functionName: 'sencheWarehouse' }]]
      .forEach(([label, target]) => add(`守卫拒绝${label}`, false, targetIsolation(target).isolated));

    // ---- 3. 导入护栏（负例，全部只读） ----
    const admin = seedData.state.users.find((u) => u.active && u.role === 'admin');
    const baselineState = {
      ...structuredClone(seedData.state),
      userId: admin.id,
      sequence: 0,
      logSequence: 0,
      samples: [],
      types: [],
      parcels: [],
      receipts: [],
      units: [],
      exceptions: [],
      logs: [],
      arrivals: [],
      arrivalCommands: {},
      commands: {},
    };
    // 导入前的专用演示文档：人员与库位已存在，业务数据尚未导入，也没有本批 demo 标识。
    const baselinePayload = JSON.stringify({ state: baselineState, members: {}, createRequests: {} });
    const baseline = createSimulatedTarget({ document: DEMO_TARGET.document, revision: 12, payloadText: baselinePayload, label: '导入前的专用演示文档（模拟）' });
    const approvals = {
      fingerprint: demoFingerprint,
      runIds: [runId],
      expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      approvedBy: 'rehearsal',
      reason: '离线预演',
    };
    const plan = (overrides = {}) => apply.applyPlan({
      seedText, currentText: baseline.snapshotText(), identities: SIM_IDENTITIES, target: DEMO_TARGET, write: false, ...overrides,
    });
    const status = (overrides) => plan(overrides).status;

    add('无身份映射时拒绝', 'refused', status({ identities: null }));
    try {
      verify.rebindMembers(seedText, { ...SIM_IDENTITIES, buyerB: SIM_IDENTITIES.buyerA });
      fail('身份槽位重复绑定被拒绝', '重复绑定未报错');
    } catch (error) {
      add('身份槽位重复绑定被拒绝', true, /必须绑定不同的账号/.test(error.message));
    }
    try {
      const missing = { ...SIM_IDENTITIES };
      delete missing.disabled;
      verify.rebindMembers(seedText, missing);
      fail('身份槽位缺失被拒绝', '缺失槽位未报错');
    } catch (error) {
      add('身份槽位缺失被拒绝', true, /缺少身份槽位映射/.test(error.message));
    }
    add('目标快照文档 ID 不符时拒绝', 'refused', status({ currentText: JSON.stringify({ _id: 'main', revision: 12, payload: baselinePayload }) }));
    add('目标快照版本非法时拒绝', 'refused', status({ currentText: JSON.stringify({ _id: DEMO_TARGET.document, revision: -1, payload: baselinePayload }) }));
    const tampered = parseJson(seedText, '种子 payload');
    tampered.state.samples[0].quantity += 1;
    add('摘要与内容不一致的种子被拒绝', 'refused', status({ seedText: JSON.stringify(tampered) }));
    add('未授权时不写入并给出审核包', 'authorization-required', status({ write: true }));
    const reviewPackage = plan({ write: true }).reviewPackage;
    add('审核包包含目标指纹、摘要、差异与写后核对项', true,
      Boolean(reviewPackage?.target?.fingerprint === demoFingerprint
        && reviewPackage?.seed?.digest === seedDigest
        && reviewPackage?.mutations?.samples?.added === EXPECTED.summary.samples
        && reviewPackage?.verificationAfterWrite?.length));
    add('授权指纹不符时拒绝', 'authorization-required', status({ approvals: { ...approvals, fingerprint: sharedFingerprint }, write: true }));
    add('授权未覆盖本次 runId 时拒绝', 'authorization-required', status({ approvals: { ...approvals, runIds: ['demo-other'] }, write: true }));
    add('授权已过期时拒绝', 'authorization-required', status({ approvals: { ...approvals, expiresAt: '2020-01-01T00:00:00Z' }, write: true }));
    const withForeignMember = parseJson(baselinePayload, '基线 payload');
    withForeignMember.members['f'.repeat(64)] = seedData.state.users[0].id;
    const dropped = plan({ currentText: JSON.stringify({ _id: DEMO_TARGET.document, revision: 12, payload: JSON.stringify(withForeignMember) }) });
    add('目标存在未映射成员时拒绝并说明撤销访问', true,
      dropped.status === 'authorization-required' && dropped.reasons.some((r) => r.includes('撤销其访问')));
    add('已授权但未确认写入时为 dry-run', 'dry-run', status({ approvals }));
    add('已授权确认写入时停在写入器缺口', 'blocked-not-implemented', status({ approvals, write: true }));

    // Guards the pinned apply does not implement yet: report, never fake.
    const sharedSnapshot = JSON.stringify({ _id: SHARED_TARGET.document, revision: 30, payload: baselinePayload });
    const sharedPlan = apply.applyPlan({ seedText, currentText: sharedSnapshot, identities: SIM_IDENTITIES, target: SHARED_TARGET, write: false });
    if (sharedPlan.status !== 'refused') {
      gaps.push({ key: 'isolation-guard', detail: `固定 SHA 的 apply 仍会为共享目标 ${SHARED_TARGET.functionName}/${SHARED_TARGET.collection}/${SHARED_TARGET.document} 生成预检（状态 ${sharedPlan.status}）；隔离只能靠调用方传对 --target，写入器落地前必须加上 writeGate 的目标隔离判定` });
    }
    try {
      apply.applyPlan({ seedText, currentText: '{not json', identities: SIM_IDENTITIES, target: DEMO_TARGET, write: false });
      gaps.push({ key: 'snapshot-parse', detail: '非法快照 JSON 未报错，需确认守卫行为' });
    } catch (error) {
      gaps.push({ key: 'snapshot-parse', detail: `非法快照 JSON 直接抛出（${error.message}）而不是返回 refused；真实导入应把它归为拒绝原因` });
    }

    // ---- 4. 模拟导入与写后读数 ----
    add('预检差异覆盖全部待导入业务数据', {
      samples: EXPECTED.summary.samples, units: EXPECTED.summary.units, logs: EXPECTED.summary.logs,
      receipts: EXPECTED.summary.receipts, exceptions: EXPECTED.summary.exceptions, arrivals: EXPECTED.summary.arrivals,
    }, {
      samples: plan({ approvals }).mutations.samples.added, units: plan({ approvals }).mutations.units.added,
      logs: plan({ approvals }).mutations.logs.added, receipts: plan({ approvals }).mutations.receipts.added,
      exceptions: plan({ approvals }).mutations.exceptions.added, arrivals: plan({ approvals }).mutations.arrivals.added,
    });

    const planSnapshot = plan({ approvals });
    const preWrite = writeGate({
      target: DEMO_TARGET,
      planRevision: 12,
      currentRevision: baseline.revision(),
      planDigest: digestOf(baseline.payloadText(), verify),
      currentDigest: digestOf(baseline.payloadText(), verify),
      capacity: { ...report.capacity, fingerprint: demoFingerprint },
      approvals,
      runId,
      now: Date.now(),
    });
    add('写入前置准入通过', { allowed: true, reasons: [] }, preWrite);
    add('预检返回的差异与状态可用于授权', 'dry-run', planSnapshot.status);

    const write = baseline.replace({ expectRevision: 12, payloadText: verify.rebindMembers(seedText, SIM_IDENTITIES), actor: 'rehearsal-import' });
    add('带版本条件的模拟写入成功且只涨一个版本', { ok: true, from: 12, to: 13 }, { ok: write.ok, from: write.from, to: write.to });

    const readback = verify.verify(baseline.payloadText());
    const readbackSummary = readback.summary;
    add('写后读数：版本递增', 13, baseline.revision());
    add('写后读数：摘要与种子一致', seedDigest, digestOf(baseline.payloadText(), verify));
    add('写后读数：契约校验通过', { ok: true, failed: [] }, { ok: readback.ok, failed: readback.checks.filter((c) => !c.ok).map((c) => c.name) });
    add('写后读数：样品 / 单件 / 日志 / 异常 / 回执 / 补到 数量', EXPECTED.summary, readbackSummary);
    add('写后读数：六数与预检一致', report.six, readback.six);
    const writtenMembers = verify.parsePayload(baseline.payloadText(), '写后文档').members;
    add('写后读数：成员映射覆盖四个槽位且不含未登记身份', {
      count: 4,
      userIds: seedData.state.users.map((u) => u.id).sort(),
      outsiderMember: false,
    }, {
      count: Object.keys(writtenMembers).length,
      userIds: Object.values(writtenMembers).sort(),
      outsiderMember: Object.hasOwn(writtenMembers, createHash('sha256').update(SIM_IDENTITIES.outsider).digest('hex')),
    });
    add('写后读数：容量仍在上限内', true, readback.capacity.withinGate);

    // ---- 5. 重复执行无变化 ----
    const replay = apply.applyPlan({ seedText, currentText: baseline.snapshotText(), identities: SIM_IDENTITIES, target: DEMO_TARGET, approvals, write: true });
    add('同版本同成员重复导入为 no-op', 'no-op', replay.status);
    add('重复导入不产生写入：revision 与摘要不变', { revision: 13, digest: seedDigest, writes: 1 },
      { revision: baseline.revision(), digest: digestOf(baseline.payloadText(), verify), writes: baseline.writeHistory().length });

    // ---- 6. 版本冲突时停止 ----
    const conflictDoc = createSimulatedTarget({ document: DEMO_TARGET.document, revision: 12, payloadText: baselinePayload, label: '版本冲突场景（模拟）' });
    const conflictPlanDigest = digestOf(conflictDoc.payloadText(), verify);
    // 两账号联调在同一专用文档里先写了一条操作记录。
    const otherSession = verify.parsePayload(baselinePayload, '冲突场景文档');
    otherSession.state.logs.push({ id: 'log-other-session', sampleId: '', parcelId: '', sampleName: '待认领包裹', actorId: admin.id, actor: admin.name, action: 'scan', detail: '另一账号刚写入', time: '2026-11-23 13:50:00' });
    const otherRevision = conflictDoc.writeFromOtherSession({ payloadText: JSON.stringify(otherSession), actor: 'other-session' });
    const conflictWrite = conflictDoc.replace({ expectRevision: 12, payloadText: verify.rebindMembers(seedText, SIM_IDENTITIES), actor: 'rehearsal-import' });
    add('版本冲突时停止写入', { ok: false, status: 'revision-conflict', actualRevision: 13 },
      { ok: conflictWrite.ok, status: conflictWrite.status, actualRevision: conflictWrite.actualRevision });
    add('版本冲突后不覆盖他人写入', { revision: otherRevision, digest: digestOf(JSON.stringify(otherSession), verify), writes: 1 },
      { revision: conflictDoc.revision(), digest: digestOf(conflictDoc.payloadText(), verify), writes: conflictDoc.writeHistory().length });
    const staleGate = writeGate({
      target: DEMO_TARGET,
      planRevision: 12,
      currentRevision: conflictDoc.revision(),
      planDigest: conflictPlanDigest,
      currentDigest: digestOf(conflictDoc.payloadText(), verify),
      capacity: { ...report.capacity, fingerprint: demoFingerprint },
      approvals,
      runId,
      now: Date.now(),
    });
    add('写入前置准入同样拦住版本漂移', false, staleGate.allowed);

    // ---- 7. 定向恢复 ----
    const inScope = verify.parsePayload(baseline.payloadText(), '写后文档');
    inScope.state.samples[0].detail = '彩排时补充的说明';
    const inScopeAllowed = verify.resetPreview({ currentText: JSON.stringify(inScope), seedText });
    add('本批范围内的改动允许恢复固定快照', true, inScopeAllowed.allowed);
    add('恢复声明保留审计并要求备份', { keepsAudit: true, backupRequired: true }, { keepsAudit: inScopeAllowed.keepsAudit, backupRequired: inScopeAllowed.backupRequired });
    const restore = baseline.replace({ expectRevision: 13, payloadText: bound, actor: 'rehearsal-restore' });
    add('恢复写入带版本条件并只涨一个版本', { ok: true, from: 13, to: 14 }, { ok: restore.ok, from: restore.from, to: restore.to });
    add('恢复后回到固定快照', { digest: seedDigest, logs: EXPECTED.summary.logs, deepEqual: true }, {
      digest: digestOf(baseline.payloadText(), verify),
      logs: verify.parsePayload(baseline.payloadText(), '恢复后文档').state.logs.length,
      deepEqual: isDeepStrictEqual(verify.parsePayload(baseline.payloadText(), '恢复后文档'), verify.parsePayload(bound, '种子')),
    });

    const foreign = verify.parsePayload(baseline.payloadText(), '写后文档');
    foreign.state.samples.push({ ...foreign.state.samples[0], id: 'sample-sim-foreign', code: 'SY-SIM-999' });
    add('含种子之外样品时拒绝恢复', false, verify.resetPreview({ currentText: JSON.stringify(foreign), seedText }).allowed);

    const extraLog = verify.parsePayload(baseline.payloadText(), '写后文档');
    extraLog.state.logs.push({ ...extraLog.state.logs[0], id: 'log-sim-extra' });
    add('恢复会移除审计时拒绝', false, verify.resetPreview({ currentText: JSON.stringify(extraLog), seedText }).allowed);

    const noMarker = verify.parsePayload(baseline.payloadText(), '写后文档');
    delete noMarker.demo;
    add('缺少本批 demo 标识时拒绝恢复', false, verify.resetPreview({ currentText: JSON.stringify(noMarker), seedText }).allowed);

    // ---- 结论与剩余条件 ----
    const blockers = [
      { key: 'identities', detail: '真实身份绑定：admin/buyerA/buyerB/disabled 四个槽位需填真实 OpenID，admin 必须与云端既有管理员一致；未登记账号不得入库。目前账号 B 尚不是演示仓库成员。' },
      { key: 'images', detail: `图片引用：种子不含 fileID，需在授权桶 ${IMAGE_DIRECTORY} 上传后回填，或确认演示不含图片。` },
      { key: 'current-revision', detail: `专用文档 ${DEMO_TARGET.collection}/${DEMO_TARGET.document} 的当前 revision 必须在写入前现场读取；导入是整文档替换，会移除文档里不在种子内的行（含两账号烟测行）。` },
      { key: 'exclusive-window', detail: '导入与两账号真机测试不能同时进行：先导出测试证据再导入，或导入后再开测，避免互相覆盖。' },
      { key: 'writer', detail: '受控写入器未实现：apply 授权预检通过后返回 blocked-not-implemented，缺少写前备份、revision CAS 与写后核对的云端适配层。' },
      { key: 'authorization', detail: '需要授权文件：目标指纹、runId、到期时间、批准人与理由，缺一项即停在写前。' },
    ];
    if (report.unsupported.length) {
      gaps.push({ key: 'unsupported', detail: `数据包明确不覆盖：${report.unsupported.map((item) => `${item.label}（${item.blockedBy}）`).join('；')}` });
    }

    const ok = checks.every((check) => check.ok);
    const evidence = {
      ok,
      sha,
      shaSubject: String(git(['log', '-1', '--format=%s', sha])).trim(),
      tree: path.relative(REPO_ROOT, treeDir),
      runId,
      target: { ...DEMO_TARGET, fingerprint: demoFingerprint, imageDirectory: IMAGE_DIRECTORY, isolated: targetIsolation(DEMO_TARGET).isolated },
      sharedTarget: { ...SHARED_TARGET, fingerprint: sharedFingerprint },
      expected: { digest: EXPECTED.digest, bytes: EXPECTED.bytes, summary: EXPECTED.summary, six: report.six },
      baseline: { document: DEMO_TARGET.document, revision: 12, note: '模拟导入前状态：人员与库位已存在、业务数据为空、无本批 demo 标识' },
      simulated: { writtenRevision: 13, restoredRevision: 14, conflictRevision: 13, writes: baseline.writeHistory() },
      checks,
      gaps,
      blockers,
    };
    return evidence;
  }).catch((error) => {
    throw new Error(`固定 SHA ${sha} 的预演未完成：${error.message}`);
  });
}

Promise.resolve()
  .then(() => {
    const flags = parseArgs(process.argv.slice(2));
    const sha = typeof flags.sha === 'string' ? flags.sha : PINNED_SHA;
    return main(flags, sha).then((evidence) => ({ evidence, flags }));
  })
  .then(({ evidence, flags }) => {
    const out = typeof flags.out === 'string'
      ? flags.out
      : path.join(OUT_ROOT, `rehearsal-${evidence.sha.slice(0, 12)}.json`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(evidence, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify({ ...evidence, evidencePath: out }, null, 2)}\n`);
    if (!evidence.ok) process.exitCode = 1;
  })
  .catch((error) => {
    // 固定 SHA 不可用或该提交跑不通预演：以退出码 2 中止，不产出“通过”证据。
    process.stderr.write(`预演失败：${error.message}\n`);
    process.exitCode = 2;
  });
