// 快递公司名称来自 sample-form 的表单选项（pages/sample-form/index.js），这里只做名称到供应商编码的映射。
// 编码取两家候选供应商的公开文档；正式联调前须逐项核对（见 docs/logistics-tracking-adapter.md）。
const CARRIERS = [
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
const VERIFICATION = {
  kuaidi100: { 顺丰速运: 'phone', 中通快递: 'phone', 京东物流: 'customer' },
  kdniao: { 顺丰速运: 'phone', 京东物流: 'customer' },
};

// 未登记承运商（含表单里的「其他快递」）返回 null，由调用方转成 UNSUPPORTED_CARRIER。
function resolveCarrier(provider, name) {
  const key = String(name || '').trim();
  const carrier = CARRIERS.find((item) => item.name === key);
  const code = carrier && carrier.codes[provider];
  if (!code) return null;
  return {
    name: carrier.name,
    code,
    verification: (VERIFICATION[provider] || {})[carrier.name] || null,
  };
}

module.exports = { CARRIERS, VERIFICATION, resolveCarrier };
