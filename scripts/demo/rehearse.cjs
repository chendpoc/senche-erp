#!/usr/bin/env node
// Formal seed-import rehearsal. Runs against a whole-tree snapshot of the pinned
// commit, never against this branch's copy of the demo scripts, so the rehearsal
// exercises the exact guard/generator that the integration branch fixed:
//
//   node scripts/demo/rehearse.cjs [--sha <sha>] [--out <file>]
//
// Offline: no network, no credentials, no cloud SDK. "Writing" happens only in the
// in-memory simulated demo document below, which models the guarantees the future
// import writer must provide: full-tuple target admission evaluated inside the write
// entry on a fresh read, revision compare-and-swap, and read-back.
// Expected numbers and the digest are contract values for the pinned SHA; when the
// data package changes on purpose, update EXPECTED together with the doc.

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const REPO_ROOT = path.resolve(path.dirname(module.filename), '..', '..');
const OUT_ROOT = path.join(path.dirname(module.filename), '.out');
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
// The authorized target is the whole tuple, not a prefix match: a different AppID or
// environment is another cloud account, and another `demo-*` document is another run.
const TARGET_FIELDS = ['appId', 'envId', 'functionName', 'collection', 'document'];

// Simulated identity slots. Not real accounts and never written anywhere; apply
// only hashes them into member keys, exactly like the real import does.
const SIM_IDENTITIES = {
  admin: 'sim-openid-admin-0001',
  buyerA: 'sim-openid-buyer-a-001',
  buyerB: 'sim-openid-buyer-b-001',
  disabled: 'sim-openid-disabled-01',
  outsider: 'sim-openid-outsider-01',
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

// Rebuild the pinned commit into a scratch tree from real Git objects on every run,
// then verify it against the commit's own tree object. A directory left over from an
// earlier run is deleted first, so there is no cache whose provenance could be stale.
function extractPinned(sha) {
  try {
    git(['cat-file', '-e', `${sha}^{commit}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const detail = String(error.stderr || error.message).trim();
    throw new Error(`固定 SHA ${sha} 在本地对象库中不可用（${detail}）。先 git fetch origin，或用 --sha 指定已存在的提交；不得改用其他基线冒充。`);
  }
  const dir = path.join(OUT_ROOT, `pinned-${sha.slice(0, 12)}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const tar = git(['archive', '--format=tar', sha]);
  execFileSync('tar', ['-xf', '-', '-C', dir], { input: tar, maxBuffer: 1 << 28 });
  const verification = verifySnapshot(dir, sha);
  return { dir, verification: { ...verification, tamperDetected: proveTamperDetection(dir, sha, verification) } };
}

// Complete provenance check: the file set and every blob hash must equal the commit's
// tree, so an edited or stale extraction cannot pass as the pinned source.
function verifySnapshot(dir, sha) {
  const entries = String(git(['ls-tree', '-r', '-z', '--full-tree', sha], { encoding: 'utf8' }))
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      const [, , blob] = line.slice(0, tab).split(' ');
      return { blob, file: line.slice(tab + 1) };
    });
  const expected = new Set(entries.map((entry) => entry.file));
  const problems = [];
  let bytes = 0;
  entries.forEach((entry) => {
    const file = path.join(dir, entry.file);
    if (!fs.existsSync(file)) { problems.push(`${entry.file} 缺失`); return; }
    const content = fs.readFileSync(file);
    bytes += content.length;
    const blob = createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${content.length}\0`), content])).digest('hex');
    if (blob !== entry.blob) problems.push(`${entry.file} 内容与提交树不一致`);
  });
  const walk = (relative) => {
    fs.readdirSync(path.join(dir, relative)).forEach((name) => {
      const next = relative ? `${relative}/${name}` : name;
      if (fs.statSync(path.join(dir, next)).isDirectory()) walk(next);
      else if (!expected.has(next)) problems.push(`${next} 不在提交树中`);
    });
  };
  walk('');
  if (problems.length) {
    throw new Error(`固定 SHA ${sha} 的解包快照与提交树不一致：${problems.slice(0, 5).join('；')}`);
  }
  return { files: entries.length, bytes, treeOk: true };
}

// The check above is only evidence if it can fail: one edited byte in the freshly
// extracted tree must be rejected. The original bytes are restored immediately.
function proveTamperDetection(dir, sha) {
  const file = path.join(dir, 'scripts', 'demo', 'verify.cjs');
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, Buffer.concat([original, Buffer.from('\n// tamper probe\n')]));
  try {
    verifySnapshot(dir, sha);
  } catch (error) {
    if (/不一致/.test(error.message)) return true;
    throw error;
  } finally {
    fs.writeFileSync(file, original);
  }
  throw new Error('快照被篡改后仍通过校验：逐 blob 校验无效，来源证据不可用');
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

// Digest of the generated state only: this is the package's own contract value
// (payload.demo.digest), compared against EXPECTED.
const digestOf = (payloadText, verify) => createHash('sha256')
  .update(JSON.stringify(verify.parsePayload(payloadText, 'payload').state)).digest('hex');

// Digest of the entire document payload: state + members + createRequests + demo
// marker. The plan side and the write side each read the document themselves, so a
// drift in members or the demo marker is caught too, not only in business rows.
const payloadDigest = (payloadText) => createHash('sha256')
  .update(JSON.stringify(parseJson(payloadText, 'payload'))).digest('hex');

function targetIsolation(target) {
  const reasons = TARGET_FIELDS
    .filter((field) => target?.[field] !== DEMO_TARGET[field])
    .map((field) => `${field} 应为 ${DEMO_TARGET[field]}，实际 ${target?.[field]}`);
  return { isolated: reasons.length === 0, reasons };
}

// Pre-write admission for the real import. Both payload digests are inputs from
// separate reads: the plan snapshot the caller planned against, and a read taken at
// write time. Judging the write with this function keeps doc and code in one place.
function writeGate({ target, planRevision, currentRevision, planPayloadDigest, currentPayloadDigest, capacity, approvals, runId, now }) {
  const reasons = [];
  const isolation = targetIsolation(target);
  if (!isolation.isolated) reasons.push(`目标不是授权的隔离演示目标：${isolation.reasons.join('；')}`);
  if (!Number.isSafeInteger(planRevision) || planRevision !== currentRevision) {
    reasons.push(`预检之后文档版本已变化：预检基于 revision ${planRevision}，实际 ${currentRevision}`);
  }
  if (planPayloadDigest !== currentPayloadDigest) reasons.push('预检所读快照的完整 payload 摘要与写入前不同');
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
    // Same contract the real writer must offer: admission runs inside the write entry
    // on a fresh read, the caller must state the revision it planned against, and a
    // successful write bumps exactly one revision. A denied admission leaves both the
    // revision and the write history untouched.
    replace({ expectRevision, payloadText: next, actor, admit }) {
      if (typeof admit !== 'function') {
        return { ok: false, status: 'refused', reasons: ['模拟写入必须经过写前准入判定'], revision: doc.revision, writes: history.length };
      }
      const admission = admit();
      if (!admission.allowed) {
        return { ok: false, status: 'admission-denied', reasons: admission.reasons, revision: doc.revision, writes: history.length };
      }
      if (!Number.isSafeInteger(expectRevision)) {
        return { ok: false, status: 'refused', reasons: ['写入必须声明期望 revision'], revision: doc.revision, writes: history.length };
      }
      if (expectRevision !== doc.revision) {
        return { ok: false, status: 'revision-conflict', reason: `期望 revision ${expectRevision}，实际 ${doc.revision}`, actualRevision: doc.revision, writes: history.length };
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

function main(sha) {
  const snapshot = extractPinned(sha);
  const treeDir = snapshot.dir;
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

    // ---- 1. 固定 SHA 快照、目标与数据包契约 ----
    add('固定 SHA 快照与提交树逐 blob 一致（每次运行从 Git 对象重建）', true, snapshot.verification.treeOk);
    add('快照被篡改时同一校验会失败', true, snapshot.verification.tamperDetected);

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

    // ---- 2. 隔离演示目标（完整授权目标，逐字段相等） ----
    const demoFingerprint = apply.targetFingerprint(DEMO_TARGET);
    const sharedFingerprint = apply.targetFingerprint(SHARED_TARGET);
    add('隔离目标与共享目标的指纹不同', true, demoFingerprint !== sharedFingerprint);
    add('隔离目标通过目标隔离守卫', { isolated: true, reasons: [] }, targetIsolation(DEMO_TARGET));
    [
      ['共享集合', { ...DEMO_TARGET, collection: SHARED_TARGET.collection }],
      ['共享函数', { ...DEMO_TARGET, functionName: SHARED_TARGET.functionName }],
      ['共享文档名', { ...DEMO_TARGET, document: SHARED_TARGET.document }],
      ['错误的 AppID', { ...DEMO_TARGET, appId: 'wx0000000000000000' }],
      ['错误的环境', { ...DEMO_TARGET, envId: 'cloud1-0000000000000000' }],
      ['同前缀的其他演示文档', { ...DEMO_TARGET, document: 'demo-20261124' }],
    ].forEach(([label, target]) => add(`守卫拒绝${label}`, false, targetIsolation(target).isolated));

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
    // 计划快照：正式导入前独立读出的一份文档快照，预检差异与写前准入都以它为准。
    const planSnapshotText = baseline.snapshotText();
    const planSnapshot = { revision: baseline.revision(), payloadDigest: payloadDigest(baseline.payloadText()) };
    const approvals = {
      fingerprint: demoFingerprint,
      runIds: [runId],
      expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      approvedBy: 'rehearsal',
      reason: '离线预演',
    };
    const plan = (overrides = {}) => apply.applyPlan({
      seedText, currentText: planSnapshotText, identities: SIM_IDENTITIES, target: DEMO_TARGET, write: false, ...overrides,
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
      gaps.push({ key: 'isolation-guard', detail: `固定 SHA 的 apply 仍会为共享目标 ${SHARED_TARGET.functionName}/${SHARED_TARGET.collection}/${SHARED_TARGET.document} 生成预检（状态 ${sharedPlan.status}）；本预演的 writeGate 已按完整目标五元组判定并接进模拟写入口，但云端写入器落地前必须复用同一判定` });
    }
    try {
      apply.applyPlan({ seedText, currentText: '{not json', identities: SIM_IDENTITIES, target: DEMO_TARGET, write: false });
      gaps.push({ key: 'snapshot-parse', detail: '非法快照 JSON 未报错，需确认守卫行为' });
    } catch (error) {
      gaps.push({ key: 'snapshot-parse', detail: `非法快照 JSON 直接抛出（${error.message}）而不是返回 refused；真实导入应把它归为拒绝原因` });
    }

    // ---- 4. 写前准入、模拟导入与写后读数 ----
    add('预检差异覆盖全部待导入业务数据', {
      samples: EXPECTED.summary.samples, units: EXPECTED.summary.units, logs: EXPECTED.summary.logs,
      receipts: EXPECTED.summary.receipts, exceptions: EXPECTED.summary.exceptions, arrivals: EXPECTED.summary.arrivals,
    }, {
      samples: plan({ approvals }).mutations.samples.added, units: plan({ approvals }).mutations.units.added,
      logs: plan({ approvals }).mutations.logs.added, receipts: plan({ approvals }).mutations.receipts.added,
      exceptions: plan({ approvals }).mutations.exceptions.added, arrivals: plan({ approvals }).mutations.arrivals.added,
    });
    add('预检返回的差异与状态可用于授权', 'dry-run', plan({ approvals }).status);

    const capacityContract = { ...report.capacity, fingerprint: demoFingerprint };
    // Admission is evaluated inside the write entry and re-reads the simulated
    // document there, so the "current" side of every comparison is a write-time read
    // that is independent of the plan snapshot passed in.
    const admissionFor = (doc, plan = planSnapshot, overrides = {}) => () => writeGate({
      target: overrides.target ?? DEMO_TARGET,
      planRevision: plan.revision,
      planPayloadDigest: plan.payloadDigest,
      currentRevision: doc.revision(),
      currentPayloadDigest: payloadDigest(doc.payloadText()),
      capacity: overrides.capacity ?? capacityContract,
      approvals: overrides.approvals === undefined ? approvals : overrides.approvals,
      runId: overrides.runId ?? runId,
      now: Date.now(),
    });

    add('写入前置准入通过（计划快照与写前快照独立读取）', { allowed: true, reasons: [] }, admissionFor(baseline)());

    // Negative cases through the real write entry: a denied admission must leave both
    // the revision and the write count untouched.
    const denied = (label, overrides) => {
      const before = { revision: baseline.revision(), writes: baseline.writeHistory().length };
      const result = baseline.replace({
        expectRevision: before.revision,
        payloadText: bound,
        actor: `denied:${label}`,
        admit: admissionFor(baseline, planSnapshot, overrides),
      });
      add(`${label}：模拟写入被准入拒绝且 revision、写入次数不变`, {
        status: 'admission-denied', revision: before.revision, writes: before.writes, hasReasons: true,
      }, {
        status: result.status, revision: baseline.revision(), writes: baseline.writeHistory().length, hasReasons: Boolean(result.reasons?.length),
      });
    };
    denied('未授权', { approvals: null });
    denied('授权指纹不符', { approvals: { ...approvals, fingerprint: sharedFingerprint } });
    denied('目标为共享函数', { target: SHARED_TARGET });
    denied('目标 AppID 不符', { target: { ...DEMO_TARGET, appId: 'wx0000000000000000' } });
    denied('目标文档不精确匹配', { target: { ...DEMO_TARGET, document: 'demo-20261124' } });

    // 版本相同但内容不同：只有完整 payload 摘要能拦住（例如计划所依据的导出快照并不是
    // 该文档当前内容，或内容被非 CAS 路径改写而 revision 未变）。
    const sameRevisionDoc = createSimulatedTarget({ document: DEMO_TARGET.document, revision: 12, payloadText: baselinePayload, label: '同版本内容不一致场景（模拟）' });
    const staleExport = verify.parsePayload(baselinePayload, '同版本计划快照');
    staleExport.state.logs.push({ ...seedData.state.logs[0], id: 'log-stale-export' });
    const staleDigest = payloadDigest(JSON.stringify(staleExport));
    const staleWrite = sameRevisionDoc.replace({
      expectRevision: 12,
      payloadText: bound,
      actor: 'rehearsal-import',
      admit: admissionFor(sameRevisionDoc, { revision: 12, payloadDigest: staleDigest }),
    });
    add('同版本但计划快照内容不符：准入拒绝且不写入', { status: 'admission-denied', revision: 12, writes: 0 },
      { status: staleWrite.status, revision: sameRevisionDoc.revision(), writes: sameRevisionDoc.writeHistory().length });
    add('同版本内容不符时写入前置准入同样拒绝', false, writeGate({
      target: DEMO_TARGET, planRevision: 12, currentRevision: 12,
      planPayloadDigest: staleDigest, currentPayloadDigest: payloadDigest(baselinePayload),
      capacity: capacityContract, approvals, runId, now: Date.now(),
    }).allowed);

    const write = baseline.replace({ expectRevision: planSnapshot.revision, payloadText: bound, actor: 'rehearsal-import', admit: admissionFor(baseline) });
    add('带版本条件与准入的模拟写入成功且只涨一个版本', { ok: true, from: 12, to: 13 }, { ok: write.ok, from: write.from, to: write.to });

    const readback = verify.verify(baseline.payloadText());
    const readbackSummary = readback.summary;
    add('写后读数：版本递增', 13, baseline.revision());
    add('写后读数：状态摘要与种子一致', seedDigest, digestOf(baseline.payloadText(), verify));
    add('写后读数：完整 payload 摘要与种子一致', payloadDigest(bound), payloadDigest(baseline.payloadText()));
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

    // ---- 6. 版本漂移与 CAS 冲突 ----
    const conflictDoc = createSimulatedTarget({ document: DEMO_TARGET.document, revision: 12, payloadText: baselinePayload, label: '版本冲突场景（模拟）' });
    const conflictPlan = { revision: conflictDoc.revision(), payloadDigest: payloadDigest(conflictDoc.payloadText()) };
    // 两账号联调在同一专用文档里先写了一条操作记录，落在计划快照之后、写入之前。
    const otherSession = verify.parsePayload(baselinePayload, '冲突场景文档');
    otherSession.state.logs.push({ id: 'log-other-session', sampleId: '', parcelId: '', sampleName: '待认领包裹', actorId: admin.id, actor: admin.name, action: 'scan', detail: '另一账号刚写入', time: '2026-11-23 13:50:00' });
    const otherPayloadText = JSON.stringify(otherSession);
    const otherRevision = conflictDoc.writeFromOtherSession({ payloadText: otherPayloadText, actor: 'other-session' });
    const driftWrite = conflictDoc.replace({ expectRevision: conflictPlan.revision, payloadText: bound, actor: 'rehearsal-import', admit: admissionFor(conflictDoc, conflictPlan) });
    add('计划快照之后他方写入：准入在写入口拒绝且不写入', { status: 'admission-denied', revision: otherRevision, writes: 1 },
      { status: driftWrite.status, revision: conflictDoc.revision(), writes: conflictDoc.writeHistory().length });
    add('版本漂移后不覆盖他人写入', { revision: otherRevision, digest: digestOf(otherPayloadText, verify), writes: 1 },
      { revision: conflictDoc.revision(), digest: digestOf(conflictDoc.payloadText(), verify), writes: conflictDoc.writeHistory().length });

    // 准入通过之后、提交之前落入的他方写入，仍必须由 CAS 拦下。
    const racePlan = { revision: conflictDoc.revision(), payloadDigest: payloadDigest(conflictDoc.payloadText()) };
    const racePayload = verify.parsePayload(conflictDoc.payloadText(), '竞态场景文档');
    racePayload.state.logs.push({ ...racePayload.state.logs[0], id: 'log-race-session', detail: '准入之后提交之前写入' });
    const raceWrite = conflictDoc.replace({
      expectRevision: racePlan.revision,
      payloadText: bound,
      actor: 'rehearsal-import',
      admit: () => {
        const admission = admissionFor(conflictDoc, racePlan)();
        conflictDoc.writeFromOtherSession({ payloadText: JSON.stringify(racePayload), actor: 'other-session-race' });
        return admission;
      },
    });
    add('准入通过后提交前他方写入：CAS 返回版本冲突', { ok: false, status: 'revision-conflict', actualRevision: 14 },
      { ok: raceWrite.ok, status: raceWrite.status, actualRevision: raceWrite.actualRevision });
    add('CAS 冲突后不覆盖他方写入', { revision: 14, digest: digestOf(JSON.stringify(racePayload), verify), writes: 2 },
      { revision: conflictDoc.revision(), digest: digestOf(conflictDoc.payloadText(), verify), writes: conflictDoc.writeHistory().length });

    // ---- 7. 定向恢复（在同一个导入后的模拟文档上） ----
    const mutated = verify.parsePayload(baseline.payloadText(), '导入后文档');
    mutated.state.samples[0].description = '彩排时补充的说明';
    const mutationWrite = baseline.replace({
      expectRevision: 13,
      payloadText: JSON.stringify(mutated),
      actor: 'rehearsal-mutation',
      admit: admissionFor(baseline, { revision: 13, payloadDigest: payloadDigest(baseline.payloadText()) }),
    });
    add('彩排改动写入同一个模拟文档', { ok: true, from: 13, to: 14 }, { ok: mutationWrite.ok, from: mutationWrite.from, to: mutationWrite.to });
    const mutatedText = baseline.payloadText();
    add('改动确实存在于该文档上', { detailChanged: true, digestChanged: true, logs: EXPECTED.summary.logs, receipts: EXPECTED.summary.receipts }, {
      detailChanged: verify.parsePayload(mutatedText, '改动后文档').state.samples[0].description !== verify.parsePayload(bound, '种子').state.samples[0].description,
      digestChanged: payloadDigest(mutatedText) !== payloadDigest(bound),
      logs: verify.parsePayload(mutatedText, '改动后文档').state.logs.length,
      receipts: verify.parsePayload(mutatedText, '改动后文档').state.receipts.length,
    });

    const restorePreview = verify.resetPreview({ currentText: mutatedText, seedText });
    add('本批范围内的改动允许恢复固定快照', true, restorePreview.allowed);
    add('恢复声明保留审计并要求备份', { keepsAudit: true, backupRequired: true }, { keepsAudit: restorePreview.keepsAudit, backupRequired: restorePreview.backupRequired });
    const restoreDocument = (doc, planned) => doc.replace({
      expectRevision: planned.revision,
      payloadText: bound,
      actor: 'rehearsal-restore',
      admit: () => {
        const admission = admissionFor(doc, planned)();
        return admission.allowed ? verify.resetPreview({ currentText: doc.payloadText(), seedText: bound }) : admission;
      },
    });
    const restore = restoreDocument(baseline, { revision: 14, payloadDigest: payloadDigest(mutatedText) });
    add('恢复写入带版本条件并只涨一个版本', { ok: true, from: 14, to: 15 }, { ok: restore.ok, from: restore.from, to: restore.to });
    const restored = verify.parsePayload(baseline.payloadText(), '恢复后文档');
    add('恢复后与固定快照逐字段相等', true, isDeepStrictEqual(restored, verify.parsePayload(bound, '种子')));
    add('恢复后数据回到种子状态摘要', seedDigest, digestOf(baseline.payloadText(), verify));
    const beforeRestore = verify.parsePayload(mutatedText, '恢复前文档').state;
    add('恢复保留审计与回执', { logs: EXPECTED.summary.logs, receipts: EXPECTED.summary.receipts, unchanged: true }, {
      logs: restored.state.logs.length, receipts: restored.state.receipts.length,
      unchanged: isDeepStrictEqual(restored.state.logs, beforeRestore.logs) &&
        isDeepStrictEqual(restored.state.receipts, beforeRestore.receipts),
    });

    const rejected = (label, mutate) => {
      const text = JSON.stringify(mutate(verify.parsePayload(baseline.payloadText(), '恢复后文档')));
      const doc = createSimulatedTarget({ document: DEMO_TARGET.document, revision: 15, payloadText: text, label });
      const result = restoreDocument(doc, { revision: 15, payloadDigest: payloadDigest(text) });
      add(`${label}：拒绝恢复且没有模拟写入`, {
        status: 'admission-denied', revision: 15, writes: 0, unchanged: true,
      }, {
        status: result.status, revision: doc.revision(), writes: doc.writeHistory().length,
        unchanged: doc.payloadText() === text,
      });
    };
    rejected('含种子之外的样品', (data) => { data.state.samples.push({ ...data.state.samples[0], id: 'sample-sim-foreign', code: 'SY-SIM-999' }); return data; });
    rejected('恢复会移除审计', (data) => { data.state.logs.push({ ...data.state.logs[0], id: 'log-sim-extra' }); return data; });
    rejected('缺少本批 demo 标识', (data) => { delete data.demo; return data; });

    // ---- 结论与剩余条件 ----
    const blockers = [
      { key: 'identities', detail: '真实身份绑定：admin/buyerA/buyerB/disabled 四个槽位需填真实 OpenID，admin 必须与云端既有管理员一致；未登记账号不得入库。目前账号 B 尚不是演示仓库成员。' },
      { key: 'images', detail: `图片引用：种子不含 fileID，需在授权桶 ${IMAGE_DIRECTORY} 上传后回填，或确认演示不含图片。` },
      { key: 'current-revision', detail: `专用文档 ${DEMO_TARGET.collection}/${DEMO_TARGET.document} 的当前 revision 必须在写入前现场读取；导入是整文档替换，会移除文档里不在种子内的行（含两账号烟测行）。` },
      { key: 'exclusive-window', detail: '导入与两账号真机测试不能同时进行：先导出测试证据再导入，或导入后再开测，避免互相覆盖。' },
      { key: 'writer', detail: '受控写入器未实现：apply 授权预检通过后返回 blocked-not-implemented，缺少写前备份、revision CAS 与写后核对的云端适配层。本预演的 writeGate 与模拟写入口是它的契约原型，需在云端适配层逐条复用（含完整五元组判定与双快照摘要）。' },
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
      snapshot: {
        rebuild: '每次运行 rm + git archive，不复用上次解包目录',
        verification: '文件集与逐 blob 摘要比对 git ls-tree -r',
        files: snapshot.verification.files,
        bytes: snapshot.verification.bytes,
        treeOk: snapshot.verification.treeOk,
        tamperDetected: snapshot.verification.tamperDetected,
      },
      runId,
      target: { ...DEMO_TARGET, fingerprint: demoFingerprint, imageDirectory: IMAGE_DIRECTORY, isolated: targetIsolation(DEMO_TARGET).isolated },
      targetFields: TARGET_FIELDS,
      sharedTarget: { ...SHARED_TARGET, fingerprint: sharedFingerprint },
      expected: { digest: EXPECTED.digest, bytes: EXPECTED.bytes, summary: EXPECTED.summary, six: report.six },
      baseline: {
        document: DEMO_TARGET.document,
        revision: planSnapshot.revision,
        payloadDigest: planSnapshot.payloadDigest,
        note: '模拟导入前状态：人员与库位已存在、业务数据为空、无本批 demo 标识；计划快照为独立读出的一份',
      },
      simulated: {
        importedRevision: 13,
        mutatedRevision: 14,
        restoredRevision: 15,
        conflictRevision: 14,
        writes: baseline.writeHistory(),
        conflictWrites: conflictDoc.writeHistory(),
      },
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
    return main(sha).then((evidence) => ({ evidence, flags }));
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
