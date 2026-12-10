import type { DocumentWrite } from './document-write.ts';
import { flatText } from './create-signature.ts';
import { isSampleId } from './create-receipts.ts';
import { randomBytes } from 'node:crypto';

// 样品二维码：码面只有不透明令牌，映射留在服务端，与 state 并列放在仓库文档顶层
// 与人员邀请码分开命名空间；版本号进前缀，后续换算法不必回收已发出的纸签
const SAMPLE_QR_PREFIX = 'SENCHE:SQ1:';
const SAMPLE_QR_TOKEN = /^[0-9a-f]{32}$/;
export const SAMPLE_QR_PAYLOAD = /^SENCHE:SQ1:[0-9a-f]{32}$/;
export const SAMPLE_QR_NAMESPACE = /^SENCHE:SQ/i;
type WarehouseQr = { sampleQrTokens?: Record<string, unknown> | null };
const sampleQrMap = (data: WarehouseQr) => (data.sampleQrTokens && typeof data.sampleQrTokens === 'object' &&
  !Array.isArray(data.sampleQrTokens) ? data.sampleQrTokens : null);
// 缺键才是「还没发码」：存在但形状不对的条目按未发码处理，重新签发而不是把坏值当令牌返回
export function readSampleQr(data: WarehouseQr, sampleId: string) {
  const tokens = sampleQrMap(data);
  if (!tokens || !Object.hasOwn(tokens, sampleId)) return '';
  const token = tokens[sampleId];
  return typeof token === 'string' && SAMPLE_QR_TOKEN.test(token) ? token : '';
}
// 128 位随机数，提交前核对同仓唯一；样品编号被新记录复用时旧令牌在这里被覆盖，旧纸签不再指向新样品
export function mintSampleQr(data: WarehouseQr, sampleId: string) {
  const tokens = sampleQrMap(data) || (data.sampleQrTokens = {});
  const used = new Set(Object.values(tokens));
  let token = '';
  do { token = randomBytes(16).toString('hex'); } while (used.has(token));
  tokens[sampleId] = token;
  return token;
}
export const sampleQrPayload = (token: string) => (token ? SAMPLE_QR_PREFIX + token : '');
export function sampleQrSampleId(data: WarehouseQr, payload: string) {
  const tokens = sampleQrMap(data);
  if (!tokens) return '';
  const token = payload.slice(SAMPLE_QR_PREFIX.length);
  for (const [sampleId, value] of Object.entries(tokens)) {
    if (value === token) return sampleId;
  }
  return '';
}

export async function getOrCreateSampleQr(id: unknown, data: WarehouseQr, canOpen: (id: string) => unknown,
  { revision, commit, warehousePayloadLimit, report }: DocumentWrite) {
  const sampleId = flatText(id);
  if (!isSampleId(sampleId)) return { ok: false, code: 'ACTION', message: '样品编号无效' };
  // 与 getSample 同一可见规则；不存在与无权同一文案，不借错误区别暴露他人档案
  const sample = canOpen(sampleId);
  if (!sample) return { ok: false, code: 'REJECTED', message: '样品已归档或不存在' };
  const existing = readSampleQr(data, sampleId);
  // 有码直接返回：不写库、不涨 revision，历史样品因此只会补一次
  if (existing) return { ok: true, data: { payload: sampleQrPayload(existing), created: false } };
  const token = mintSampleQr(data, sampleId);
  const minted = JSON.stringify(data);
  if (Buffer.byteLength(minted, 'utf8') > warehousePayloadLimit) {
    report('sample_qr_quota', { code: 'CAPACITY' });
    return { ok: false, code: 'CAPACITY', message: '试点仓库已达容量上限，请联系管理员' };
  }
  // 并发首开只有一个提交能赢，输的一方重读后走「有码直接返回」分支
  if (!await commit(revision, minted)) return null;
  return { ok: true, data: { payload: sampleQrPayload(token), created: true } };
}
