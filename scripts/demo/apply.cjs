// Import guard. The cloud function has no server-side import action, so a seed can
// only be written by an authorised admin path. This module never writes by itself:
// it produces the review package, refuses unapproved targets, and reports the one
// remaining seam (cloud SDK + credentials) instead of pretending success.

const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { verify, rebindMembers, parsePayload } = require('./verify.cjs');

const TARGET_KEYS = ['appId', 'envId', 'functionName', 'collection', 'document'];

function targetFingerprint(target) {
  const missing = TARGET_KEYS.filter((key) => typeof target[key] !== 'string' || !target[key]);
  if (missing.length) throw new Error(`目标缺少字段：${missing.join(', ')}`);
  return createHash('sha256').update(JSON.stringify(TARGET_KEYS.map((key) => target[key]))).digest('hex');
}

function collectionDiff(current, target) {
  const keys = ['users', 'shelves', 'samples', 'types', 'parcels', 'receipts', 'arrivals', 'units', 'exceptions', 'logs'];
  const diff = {};
  keys.forEach((key) => {
    const before = new Set((current.state[key] || []).map((row) => row.id));
    const after = new Set((target.state[key] || []).map((row) => row.id));
    diff[key] = {
      before: before.size,
      after: after.size,
      added: [...after].filter((id) => !before.has(id)).length,
      removed: [...before].filter((id) => !after.has(id)).length,
    };
  });
  diff.members = { before: Object.keys(current.members || {}).length, after: Object.keys(target.members || {}).length };
  return diff;
}

function applyPlan({ seedText, currentText, identities, approvals, target, write }) {
  const result = {
    writeEvidenceStatus: 'not-written',
    target: { ...target, fingerprint: targetFingerprint(target) },
    steps: [],
  };
  if (!identities) {
    return { ...result, status: 'refused', reasons: ['缺少身份映射文件：离线种子中的成员键不能用于真实账号'] };
  }
  const bound = rebindMembers(seedText, identities);
  const check = verify(bound);
  result.steps.push({ step: 'rebind-members', ok: check.ok, capacity: check.capacity });
  if (!check.ok) {
    return { ...result, status: 'refused', reasons: check.checks.filter((item) => !item.ok).map((item) => item.name) };
  }

  const seed = parsePayload(bound, '重绑定后的种子');
  const snapshot = JSON.parse(currentText);
  if (typeof snapshot?.payload === 'string' &&
      (snapshot._id !== target.document || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0)) {
    return { ...result, status: 'refused', reasons: ['目标快照的文档 ID 或版本不匹配'] };
  }
  const current = parsePayload(currentText, '当前目标文档');
  result.mutations = collectionDiff(current, seed);
  result.idempotent = isDeepStrictEqual(current, seed);
  if (result.idempotent) return { ...result, status: 'no-op', reasons: ['目标已是同版本同成员的本批演示数据'] };

  const reasons = [];
  // 导入会整体替换 members；未映射的现有成员将失去访问，必须显式确认。
  const seedKeys = new Set(Object.keys(seed.members || {}));
  const droppedMembers = Object.keys(current.members || {}).filter((key) => !seedKeys.has(key));
  if (droppedMembers.length) reasons.push(`目标文档有 ${droppedMembers.length} 个未被映射的现有成员，导入会撤销其访问；请先补全身份映射`);
  if (approvals) {
    if (approvals.fingerprint !== result.target.fingerprint) reasons.push('授权文件的目指纹与本次目标不一致');
    if (!Array.isArray(approvals.runIds) || !approvals.runIds.includes(seed.demo.runId)) reasons.push('授权文件未覆盖本次 runId');
    const expiry = Date.parse(approvals.expiresAt);
    if (!Number.isFinite(expiry) || expiry <= Date.now()) reasons.push('授权文件到期时间无效或已过期');
  } else reasons.push('未提供授权文件：需要明确的生产/演示目标授权');
  if (reasons.length) {
    return {
      ...result,
      status: 'authorization-required',
      reasons,
      reviewPackage: {
        target: result.target,
        seed: { runId: seed.demo.runId, digest: seed.demo.digest, bytes: check.capacity.total, percentOfLimit: check.capacity.percentOfLimit },
        mutations: result.mutations,
        requiredApprovalFields: ['fingerprint', 'runIds', 'expiresAt', 'approvedBy', 'reason'],
        verificationAfterWrite: ['云端 revision 递增且 payload.demo.digest 一致', '管理员与采购分别 getSnapshot 核对六数与单件数', '非成员与停用身份直调被拒', '图片链路按授权另行验收'],
      },
    };
  }
  if (!write) return { ...result, status: 'dry-run', reasons: ['已授权，未传 --confirm-write'] };

  // Remaining seam: the seed is written with an admin database client, not through
  // the business handler. Keep it explicit instead of faking a write.
  return {
    ...result,
    status: 'blocked-not-implemented',
    reasons: ['受控导入写入器留待集成阶段实现（含写前备份与写入后核对），本轮不写云端'],
  };
}

module.exports = { applyPlan, targetFingerprint, collectionDiff };
