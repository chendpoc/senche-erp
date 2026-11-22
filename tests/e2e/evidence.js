const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SENSITIVE_KEYS = new Set([
  'openid', 'open_id', 'token', 'cookie', 'authorization', 'secret', 'password',
  'name', 'sample_name', 'actor', 'receiver', 'contact', 'department', 'phone', 'mobile', 'avatar',
  'owner_name', 'submitter_name', 'assignee_name', 'resolved_by_name', 'path', 'file_path',
  'home', 'bootstrap_open_id',
]);

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function normalizedKey(key) {
  return String(key).replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
}

function redactString(value) {
  return value
    .replace(/\/Users\/[^/\s]+/g, '/Users/<redacted>')
    .replace(/([?&](?:token|access_token|cookie|secret|password)=)[^&\s]+/gi, '$1<redacted>')
    .replace(/(\b(?:open_?id|token|cookie|secret|password|authorization)\b\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&}]+)/gi, '$1<redacted>')
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '<redacted-phone>')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g, '<redacted-authorization>');
}

function sanitizeValue(value, salt, key = '') {
  const normalized = normalizedKey(key);
  if (typeof value === 'string') {
    if (normalized === 'project') return path.basename(value);
    if (SENSITIVE_KEYS.has(normalized)) {
      return `[redacted:${createHash('sha256').update(`${salt}\0${value}`).digest('hex').slice(0, 16)}]`;
    }
    return redactString(value);
  }
  if (Array.isArray(value)) return value.map((entry) => sanitizeValue(entry, salt, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([childKey, child]) => [childKey, sanitizeValue(child, salt, childKey)]));
  }
  return value;
}

function prepareSnapshot(document, salt) {
  if (!document || !Number.isSafeInteger(document.revision) || typeof document.payload !== 'string') {
    throw new Error('目标文档缺少有效 revision 或 payload，无法建立测试快照');
  }
  const data = JSON.parse(document.payload);
  if (!data.state || typeof data.state !== 'object' || !data.members || typeof data.members !== 'object') {
    throw new Error('目标文档不是可识别的仓库状态');
  }
  if (!Array.isArray(data.state.users)) throw new Error('目标文档缺少成员列表');
  const scoped = {
    revision: document.revision,
    members: data.members,
    state: {
      ...data.state,
      users: data.state.users.map((user) => ({ id: user.id, role: user.role, active: user.active })),
    },
  };
  return { ...sanitizeValue(scoped, salt), sourceDigest: digest(scoped) };
}

function flattenSnapshot(snapshot) {
  const rows = new Map();
  if (!snapshot || !snapshot.state) throw new Error('快照格式无效');
  rows.set('revision', snapshot.revision);
  for (const [key, value] of Object.entries(snapshot.members || {})) rows.set(`members:${key}`, value);
  for (const [key, value] of Object.entries(snapshot.state)) {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => {
        if (!entry || typeof entry.id !== 'string' || !entry.id) throw new Error(`state.${key}[${index}] 缺少实体 ID`);
        rows.set(`${key}:${entry.id}`, entry);
      });
    } else if (value && typeof value === 'object') {
      for (const [childKey, child] of Object.entries(value)) rows.set(`${key}:${childKey}`, child);
    } else {
      rows.set(`state:${key}`, value);
    }
  }
  return rows;
}

function diffSnapshots(before, after, ownedKeys = new Set()) {
  const left = flattenSnapshot(before);
  const right = flattenSnapshot(after);
  const keys = new Set([...left.keys(), ...right.keys()]);
  const changes = [];
  for (const key of [...keys].sort()) {
    const hasBefore = left.has(key);
    const hasAfter = right.has(key);
    const beforeValue = left.get(key);
    const afterValue = right.get(key);
    if (hasBefore && hasAfter && JSON.stringify(canonicalize(beforeValue)) === JSON.stringify(canonicalize(afterValue))) continue;
    changes.push({
      key,
      kind: !hasBefore ? 'created' : !hasAfter ? 'deleted' : 'modified',
      before: beforeValue,
      after: afterValue,
    });
  }
  return { changes, unexpectedChanges: changes.filter((change) => !ownedKeys.has(change.key)) };
}

function registerRunEntities(snapshot, { sampleIds = [], parcelIds = [], commandIds = [], requestIds = [] } = {}) {
  const samples = new Set(sampleIds);
  const parcels = new Set(parcelIds);
  const owned = new Set(['revision', 'state:sequence', 'state:logSequence', 'state:userId']);
  for (const sample of snapshot.state.samples || []) {
    if (!samples.has(sample.id)) continue;
    owned.add(`samples:${sample.id}`);
    if (sample.typeId) owned.add(`types:${sample.typeId}`);
    if (sample.parcelId) parcels.add(sample.parcelId);
  }
  for (const parcelId of parcels) owned.add(`parcels:${parcelId}`);
  for (const key of ['receipts', 'units', 'exceptions', 'logs']) {
    for (const entry of snapshot.state[key] || []) {
      if (samples.has(entry.sampleId) || (entry.parcelId && parcels.has(entry.parcelId))) owned.add(`${key}:${entry.id}`);
    }
  }
  for (const [key, value] of Object.entries(snapshot.state.commands || {})) {
    const serialized = JSON.stringify(value);
    if (commandIds.some((id) => key === id || key.endsWith(`:${id}`)) || [...samples].some((id) => serialized.includes(`"${id}"`))) owned.add(`commands:${key}`);
  }
  for (const [key, value] of Object.entries(snapshot.state.createRequests || {})) {
    if (requestIds.some((id) => key === id || key.endsWith(`:${id}`)) || samples.has(value && value.id)) owned.add(`createRequests:${key}`);
  }
  return owned;
}

function assertRunIdAbsent(document, runId) {
  if (document && document.state && typeof document.payload !== 'string') {
    throw new Error('run ID 冲突检测必须在脱敏前对原始目标文档执行');
  }
  if (!document || typeof document.payload !== 'string') {
    throw new Error('目标文档尚未初始化，E2E 不代为初始化');
  }
  if (JSON.stringify(document).includes(runId)) throw new Error(`测试目标已包含 ${runId}，请使用新的 run ID`);
}

class EvidenceStore {
  constructor(root, target, details = {}) {
    this.salt = randomBytes(32).toString('hex');
    this.directory = path.join(root, 'docs', 'e2e-runs', target.runId);
    this.manifest = {
      schemaVersion: 1,
      runId: target.runId,
      targetFingerprint: target.fingerprint,
      startedAt: new Date().toISOString(),
      startRevision: null,
      status: 'running',
      exitCode: null,
      ...details,
    };
  }

  writeJson(filename, value) {
    fs.mkdirSync(this.directory, { recursive: true });
    const file = path.join(this.directory, filename);
    fs.writeFileSync(file, `${JSON.stringify(sanitizeValue(value, this.salt), null, 2)}\n`);
    return file;
  }

  start() {
    if (fs.existsSync(this.directory)) throw new Error(`证据目录已存在，拒绝覆盖：${this.directory}`);
    fs.mkdirSync(this.directory, { recursive: true });
    this.writeJson('manifest.json', this.manifest);
  }

  updateManifest(patch) {
    this.manifest = { ...this.manifest, ...patch };
    this.writeJson('manifest.json', this.manifest);
  }

  writeSnapshot(label, document) {
    const snapshot = prepareSnapshot(document, this.salt);
    this.writeJson(`${label}-snapshot.json`, snapshot);
    return snapshot;
  }

  finish({ status, exitCode, failure }) {
    this.updateManifest({ status, exitCode, failure: failure || '', finishedAt: new Date().toISOString() });
  }
}

module.exports = {
  EvidenceStore,
  canonicalize,
  digest,
  sanitizeValue,
  prepareSnapshot,
  flattenSnapshot,
  diffSnapshots,
  registerRunEntities,
  assertRunIdAbsent,
};
