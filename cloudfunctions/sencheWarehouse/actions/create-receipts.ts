export const CREATE_PROTOCOL = 2;
const DIGEST = /^[0-9a-f]{64}$/;
export const SAMPLE_ID = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
export const SEAL_REASON = 'closedBeforeCommit';
export const SEALED_STATE = { status: 'rejectedFinal', reason: SEAL_REASON };
const COMMITTED_KEYS = new Set(['status', 'digestVersion', 'digest', 'id']);
// 首期为保守的设计限额，不是云端容量实测：单条、每成员、每仓库与整文档 384 KiB
export const SEAL_LIMITS = { entryBytes: 256, memberEntries: 32, workspaceEntries: 128, payloadBytes: 384 * 1024 };
export const isDigest = (value: unknown) => typeof value === 'string' && DIGEST.test(value);
export const isSampleId = (value: unknown) => typeof value === 'string' && SAMPLE_ID.test(value);

// 建档请求记录只有三种合法形状：新版成功、旧版成功、封存；缺键与坏值必须区分，其余一律视为无法核实
export function createEntryShape(raw: unknown) {
  const entry = raw as Record<string, unknown> | null | undefined;
  if (entry === undefined) return 'absent';
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return 'corrupt';
  const keys = Object.keys(entry);
  if (entry.status === 'rejectedFinal') {
    return keys.sort().join(',') === 'reason,status' && entry.reason === SEAL_REASON ? 'sealed' : 'corrupt';
  }
  if (entry.status === 'committed') {
    // 只认当前支持的指纹版本；摘要与编号必须先确认原值是字符串，非字符串透传会被误认成成功
    return entry.digestVersion === CREATE_PROTOCOL && isDigest(entry.digest) && isSampleId(entry.id) &&
      keys.every((key) => COMMITTED_KEYS.has(key)) ? 'committed' : 'corrupt';
  }
  if ('status' in entry) return 'corrupt';
  return keys.sort().join(',') === 'digest,id' && isDigest(entry.digest) && isSampleId(entry.id) ? 'legacy' : 'corrupt';
}

// 缺键才是「没有记录」；已存在但取值为 null 的坏条目必须报无法核实，不得被当成空位覆盖
export function storedEntry<T>(store: Record<string, T>, key: string) {
  return Object.hasOwn(store, key) ? store[key] : undefined;
}

// 完整 UTF-8 序列化的键与值，含 JSON 引号和冒号分隔符
function sealEntryBytes(key: string, entry: unknown) {
  return Buffer.byteLength(`${JSON.stringify(key)}:${JSON.stringify(entry)}`, 'utf8');
}

// 额度按累积保留条目计：用户已看到封存也不释放名额，旧号仍须永久拒绝
export function sealQuota(data: { createRequests?: Record<string, unknown> }, userId: string, key: string) {
  const requests = data.createRequests || {};
  const sealed = Object.keys(requests)
    .filter((entryKey) => createEntryShape(requests[entryKey]) === 'sealed');
  if (sealEntryBytes(key, { status: 'rejectedFinal', reason: SEAL_REASON }) > SEAL_LIMITS.entryBytes) return 'entry';
  if (sealed.filter((entryKey) => entryKey.startsWith(`${userId}:`)).length >= SEAL_LIMITS.memberEntries) return 'member';
  if (sealed.length >= SEAL_LIMITS.workspaceEntries) return 'workspace';
  return '';
}
