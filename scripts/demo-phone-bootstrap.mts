import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { checkTarget, commitDemoWarehouse, readDemoWarehouse, type WarehouseDoc } from './demo-export-permission.mts';

const require = createRequire(import.meta.url);
const { emptyWarehouse } = require('../cloudfunctions/sencheWarehouse/handler.js');
const { grantPhoneAccess } = require('../cloudfunctions/sencheWarehouse/admin/phone-allowlist.ts');
const { phoneLookupKey } = require('../cloudfunctions/sencheWarehouse/membership.js');
const target = JSON.parse(readFileSync(new URL('../config/demo-target.json', import.meta.url), 'utf8'));
type Member = { id: string; role: string; active: boolean };
type Entry = { memberId?: string; active: boolean };

// A first grant is restricted to a known WX administrator. IAM can subsequently
// restore that same reservation if all website administrators lose access.
type BootstrapDoc = Omit<WarehouseDoc, 'payload'> & { payload?: string };
export function planBootstrap(doc: BootstrapDoc, memberId: string, phone: string, secret: string) {
  if (doc._id !== target.document || !Number.isSafeInteger(doc.revision) || doc.revision < 0) throw Error('仓库或修订号无效');
  const initial = doc.revision === 0 && doc.payload == null;
  if (initial && (memberId !== 'admin' || typeof doc.bootstrapOpenId !== 'string' ||
      !/^[A-Za-z0-9_-]{20,128}$/.test(doc.bootstrapOpenId))) throw Error('请先登记首位管理员的微信身份');
  if (!initial && (doc.revision === 0 || !doc.payload)) throw Error('仓库初始化数据不一致');
  const data = initial ? emptyWarehouse(doc.bootstrapOpenId, doc.bootstrapName || '仓库管理员') : JSON.parse(doc.payload!);
  const users = data.state.users.filter((user: Member) => user.id === memberId);
  const identities = Object.entries(data.members).filter(([, id]) => id === memberId);
  if (users.length !== 1 || !users[0].active || users[0].role !== 'admin' ||
      identities.length !== 1 || !/^[a-f0-9]{64}$/.test(identities[0][0])) throw Error('请选择已单独绑定微信的在用管理员');
  const key = phoneLookupKey(phone, secret);
  const list: Record<string, Entry> = data.people?.phoneAllowlist || {};
  const row = list[key];
  if (Object.keys(list).length && row?.memberId !== memberId) throw Error('首个管理员已经预置，请通过网页管理名单');
  if (Object.entries(data.people?.phones || {}).some(([id, value]) => id === memberId ? value !== key : value === key)) {
    throw Error('与已有手机号绑定冲突，请先核对人员资料');
  }
  if (row?.active) return null;
  const { changed } = grantPhoneAccess(data, phone, secret, { id: 'cloud-operations', name: '仓库负责人（云开发运维）' });
  if (!changed) throw Error('号码状态有变，请重新预览');
  data.people.phoneAllowlist[key].memberId = memberId;
  const payload = JSON.stringify(data);
  if (Buffer.byteLength(payload) > 384 * 1024) throw Error('变更后超出演示仓容量');
  return { revision: doc.revision + 1, payload };
}

function targetSecret() {
  const raw = execFileSync('tcb', ['-e', target.envId, 'fn', 'detail', target.functionName, '--json'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
  const data = JSON.parse(raw.slice(raw.indexOf('{'))).data;
  if (data?.FunctionName !== target.functionName || data?.Namespace !== target.envId || data?.Status !== 'Active') throw Error('当前函数与专用目标不符');
  return data.Environment.Variables.find((v: { Key: string }) => v.Key === 'SENCHE_PHONE_BINDING_SECRET')?.Value;
}

function run() {
  checkTarget(target);
  const [member, mode, expected, ...rest] = process.argv.slice(2);
  if (!/^[a-zA-Z0-9_-]{1,96}$/.test(member || '') || rest.length ||
      (mode !== undefined && (mode !== '--apply' || !/^(?:0|[1-9]\d*)$/.test(expected || ''))) || process.stdin.isTTY) {
    throw Error('用法：<管理员成员ID> [--apply <预览的revision>] < 私有号码文件');
  }
  const phone = readFileSync(0, 'utf8').trim();
  const doc = readDemoWarehouse();
  const secret = targetSecret();
  const next = planBootstrap(doc, member, phone, secret);
  if (!next || !mode) {
    console.log(JSON.stringify({ result: next ? 'preview' : 'already-effective', revision: doc.revision, member }));
    return;
  }
  if (Number(expected) !== doc.revision) throw Error('仓库版本已变，请重新预览');
  commitDemoWarehouse(doc.revision, next);
  const latest = readDemoWarehouse();
  if (latest.revision < next.revision || planBootstrap(latest, member, phone, secret) !== null) throw Error('回读未确认成功，请重新预览');
  console.log(JSON.stringify({ result: 'verified', revision: latest.revision, member }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { run(); } catch (error) {
    // CLI child errors can contain confidential configuration or database content.
    console.error(error instanceof Error && !(error instanceof SyntaxError) && !('status' in error) ? error.message : '云端操作未确认，请检查 IAM 权限并回读');
    process.exitCode = 1;
  }
}
