import type { CarriersModule, Carrier, ProviderName } from './types.ts';

// 快递公司名称来自 sample-form 的表单选项（pages/sample-form/index.js），这里只做名称到供应商编码的映射。
// 编码取两家候选供应商的公开文档；正式联调前须逐项核对（见 docs/logistics-tracking-adapter.md）。
const CARRIERS: Carrier[] = [
  { name: '顺丰速运', codes: { kuaidi100: 'shunfeng', kdniao: 'SF' } },
  { name: '圆通速递', codes: { kuaidi100: 'yuantong', kdniao: 'YTO' } },
  { name: '京东物流', codes: { kuaidi100: 'jd', kdniao: 'JD' } },
  { name: '中通快递', codes: { kuaidi100: 'zhongtong', kdniao: 'ZTO' } },
  { name: '申通快递', codes: { kuaidi100: 'shentong', kdniao: 'STO' } },
  { name: '韵达快递', codes: { kuaidi100: 'yunda', kdniao: 'YD' } },
  { name: '邮政EMS', codes: { kuaidi100: 'ems', kdniao: 'EMS' } },
];

// 供应商对部分承运商要求面单核验字段：phone 为收寄件手机号，customer 为商家编码。
// 只在负责人确认字段合法来源后才允许采集，未提供时报 VERIFICATION_REQUIRED。
//
// 约束：这里声明的每个字段都必须真的写进对应适配器的请求体，否则要么被前置拒绝、
// 要么丢掉核验值后仍然出站（白花一次计费调用）。按两家官方文档核对：
// - 快递100 实时查询（https://api.kuaidi100.com/document/5f0ffb5ebc8da837cbd8aefc.html）
//   的 param 只有 com、num、phone、from、to、resultv2、show、order、lang、needCourierInfo，
//   其中 phone 对顺丰速运、中通快递必填；**没有商家编码字段**，京东走 com=jd + num 即可。
// - 快递鸟 8002（https://www.kdniao.com/api-trackexpress）的 CustomerName 是核验载体：
//   ShipperCode=JD 必填商家编码（青龙配送编码，9 位数字＋1 位字母），
//   ShipperCode=SF 且单号非快递鸟渠道返回时填手机号后四位。
// 回归用例「每个声明的核验字段都写进请求体」钉住这一点。
const VERIFICATION: CarriersModule['VERIFICATION'] = {
  kuaidi100: { 顺丰速运: 'phone', 中通快递: 'phone' },
  kdniao: { 顺丰速运: 'phone', 京东物流: 'customer' },
};

// 未登记承运商（含表单里的「其他快递」）返回 null，由调用方转成 UNSUPPORTED_CARRIER。
function resolveCarrier(provider: ProviderName, name: unknown) {
  const key = String(name || '').trim();
  const carrier = CARRIERS.find((item) => item.name === key);
  const code = carrier && carrier.codes[provider];
  if (!carrier || !code) return null;
  return {
    name: carrier.name,
    code,
    verification: (VERIFICATION[provider] || {})[carrier.name] || null,
  };
}

const api: CarriersModule = { CARRIERS, VERIFICATION, resolveCarrier };

module.exports = api;
