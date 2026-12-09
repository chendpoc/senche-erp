import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { withDemoSession, type WarehouseDoc } from './demo/postgres.mts';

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
  return { revision: doc.revision + 1, payload };
}

async function run() {
  const [member, mode, expected, ...rest] = process.argv.slice(2);
  if (!/^[a-zA-Z0-9_-]{1,96}$/.test(member || '') || rest.length ||
      (mode !== undefined && (mode !== '--apply' || !/^(?:0|[1-9]\d*)$/.test(expected || ''))) || process.stdin.isTTY) {
    throw Error('用法：<管理员成员ID> [--apply <预览的revision>] < 私有号码文件');
  }
  const phone = readFileSync(0, 'utf8').trim();
  const secret = process.env.SENCHE_DEMO_PHONE_BINDING_SECRET;
  if (!secret || secret.length < 32 || !/^1[3-9]\d{9}$/.test(phone)) throw Error('演示函数的手机号绑定密钥或输入号码无效');
  await withDemoSession(async session => {
    if (!await session.isBound()) {
      const openid = process.env.SENCHE_INITIAL_ADMIN_OPENID;
      if (member !== 'system-bootstrap' || !openid || !/^[A-Za-z0-9_-]{20,128}$/.test(openid)) {
        throw Error('新演示仓须以 system-bootstrap 和指定的管理员微信身份初始化');
      }
      if (!mode) {
        console.log(JSON.stringify({ result: 'preview', revision: 0, member }));
        return;
      }
      if (expected !== '0') throw Error('新仓预览修订号须为 0');
      await session.provision(openid, phone, secret);
    } else {
      const doc = await session.read();
      const next = planBootstrap(doc, member, phone, secret);
      if (!next || !mode) {
        console.log(JSON.stringify({ result: next ? 'preview' : 'already-effective', revision: doc.revision, member }));
        return;
      }
      if (Number(expected) !== doc.revision) throw Error('仓库版本已变，请重新预览');
      await session.commit(doc, next.payload);
    }
    const latest = await session.read();
    if (planBootstrap(latest, member, phone, secret) !== null) throw Error('回读未确认成功，请重新预览');
    console.log(JSON.stringify({ result: 'verified', revision: latest.revision, member }));
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await run(); } catch {
    console.error('演示管理员授权未确认，请核对输入、预览修订号、专用 PostgreSQL 目标和绑定密钥');
    process.exitCode = 1;
  }
}
