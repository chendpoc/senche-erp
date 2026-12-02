import type { ProductRecord } from './product.ts';
import type { SampleOrder } from './orders.ts';

export const actors = [
  { id: 'admin', role: 'admin', name: '仓储管理员', initials: '管' },
  { id: 'quality', role: 'quality', name: '品控专员', initials: '品' },
  { id: 'buyer', role: 'buyer', name: '买手 · 林悦', initials: '林' },
  { id: 'designer', role: 'designer', name: '设计专员', initials: '设' },
  { id: 'other-buyer', role: 'buyer', name: '买手 · 周宁', initials: '周' },
  { id: 'order-reviewer', role: 'reviewer', name: '订货审核专员', initials: '审' },
] as const;

export type Actor = typeof actors[number];
type SampleInfo = { name: string; supplier: string; spec: string; quantity: number };
export type QualityStatus = 'not_started' | 'in_progress' | 'complete';
export type Quality = {
  qualification: QualityStatus;
  capacity: string;
  credentials: string;
  notes: string;
  completed: boolean;
};
export type Pricing = { market: number | null; verified: number | null; notes: string; completed: boolean };
export type Receipt = { carrier: string; tracking: string; shelf: string; quantity: number; notes: string };
export type Sample = SampleInfo & {
  id: string;
  qrToken: string;
  submitterId: Actor['id'];
  createdAt: string;
  quality?: Quality;
  pricing?: Pricing;
  receipt?: Receipt;
  product?: ProductRecord;
  order?: SampleOrder;
};

export const qualityLabels: Record<QualityStatus, string> = {
  not_started: '未开始', in_progress: '进行中', complete: '已完成',
};

const completeQuality = (quality?: Quality) => Boolean(
  quality?.completed && quality.qualification === 'complete' && quality.capacity.trim() && quality.credentials.trim(),
);
const isPrice = (value: number | null) => value !== null && Number.isFinite(value) && value >= 0;
const completePricing = (pricing?: Pricing) => Boolean(
  pricing?.completed && isPrice(pricing.market) && isPrice(pricing.verified),
);
const completeSample = (sample: SampleInfo) => Boolean(
  sample.name.trim() && sample.supplier.trim() && sample.spec.trim() && Number.isSafeInteger(sample.quantity) && sample.quantity > 0,
);

export function progress(sample: Sample) {
  const quality = completeQuality(sample.quality);
  const pricing = completePricing(sample.pricing);
  return { received: Boolean(sample.receipt), quality, pricing, ready: quality && pricing && completeSample(sample) };
}

export function canRead(actor: Actor, sample: Sample) {
  return actor.role !== 'buyer' || actor.id === sample.submitterId;
}

export function qrPayload(sample: Sample) {
  return `SENCHE:DEMO-SAMPLE:${sample.qrToken}`;
}

export function lookupSample(samples: Sample[], actor: Actor, query: string) {
  const key = query.trim();
  return samples.find((sample) => canRead(actor, sample)
    && (sample.id.toUpperCase() === key.toUpperCase() || qrPayload(sample) === key));
}

const info = (data: FormData, key: string) => String(data.get(key) ?? '').trim();
const price = (data: FormData, key: string) => {
  const raw = info(data, key);
  return raw ? Number(raw) : null;
};

export function createSample(samples: Sample[], actor: Actor, data: FormData): Sample {
  const fields = {
    name: info(data, 'name'), supplier: info(data, 'supplier'), spec: info(data, 'spec'),
    quantity: Number(info(data, 'quantity')),
  };
  if (!completeSample(fields)) throw new Error('请填写名称、供应商、规格及有效数量。');
  const sequence = samples.reduce((max, sample) => Math.max(Number(sample.id.slice(3)), max), 2040) + 1;
  return {
    ...fields, id: `SP-${sequence}`, qrToken: crypto.randomUUID(), submitterId: actor.id, createdAt: new Date().toISOString(),
  };
}

export type EditableNode = 'inbound' | 'quality' | 'pricing';

export function canEdit(actor: Actor, sample: Sample, node: EditableNode) {
  if (!canRead(actor, sample)) return false;
  if (node === 'quality') return actor.role === 'quality';
  if (node === 'inbound') return actor.role === 'admin' && !sample.receipt;
  return actor.role === 'admin';
}

export function saveStep(sample: Sample, actor: Actor, node: EditableNode, data: FormData, completed: boolean): Sample {
  if (!canEdit(actor, sample, node)) throw new Error('当前角色无权执行该操作。');

  if (node === 'inbound') {
    const receipt = {
      carrier: info(data, 'carrier'), tracking: info(data, 'tracking'), shelf: info(data, 'shelf'),
      quantity: Number(info(data, 'quantity')), notes: info(data, 'notes'),
    };
    if (!receipt.carrier || !receipt.tracking || !receipt.shelf || !Number.isSafeInteger(receipt.quantity)
      || receipt.quantity <= 0 || receipt.quantity > sample.quantity) {
      throw new Error('请填写物流、运单、货架和有效的实收数量。');
    }
    return { ...sample, receipt };
  }

  if (node === 'quality') {
    const qualification = info(data, 'qualification');
    if (qualification !== 'not_started' && qualification !== 'in_progress' && qualification !== 'complete') {
      throw new Error('请选择有效的供应商资质审核状态。');
    }
    const quality: Quality = {
      qualification, capacity: info(data, 'capacity'), credentials: info(data, 'credentials'),
      notes: info(data, 'notes'), completed,
    };
    if (completed && !completeQuality(quality)) throw new Error('完成品控前，请完成供应商资质审核并填写产能及生产资质。');
    return { ...sample, quality };
  }

  const pricing = { market: price(data, 'market'), verified: price(data, 'verified'), notes: info(data, 'notes'), completed };
  if ([pricing.market, pricing.verified].some((value) => value !== null && !isPrice(value))) {
    throw new Error('报价金额必须是有效的非负数字。');
  }
  if (completed && !completePricing(pricing)) throw new Error('完成核价前，请填写市场报价和核定报价。');
  return { ...sample, pricing };
}

const verifiedQuality: Quality = {
  qualification: 'complete', capacity: '20,000 件 / 月', credentials: '营业执照、生产许可证已核验',
  notes: '已核验供应商证照与生产记录。', completed: true,
};

export const demoSamples: Sample[] = [
  {
    id: 'SP-2041', name: '轻量收纳旅行包', supplier: '宁波禾川制品', spec: '深橄榄绿 · 18 L', quantity: 3,
    qrToken: 'e3eeae4a-32eb-468b-b170-16da25138f71', submitterId: 'buyer', createdAt: '2026-12-01T02:24:00Z',
    quality: { ...verifiedQuality, qualification: 'in_progress', credentials: '', notes: '', completed: false },
    pricing: { market: 88, verified: null, notes: '', completed: false },
  },
  {
    id: 'SP-2040', name: '折叠硅胶水杯', supplier: '义乌九木实业', spec: '暖灰色 · 350 mL', quantity: 2,
    qrToken: 'fdc1cf85-d995-46e6-bc6c-70b7624aa76b', submitterId: 'other-buyer', createdAt: '2026-11-30T08:12:00Z',
    quality: verifiedQuality, pricing: { market: 29.9, verified: 24.5, notes: '', completed: true },
    receipt: { carrier: '顺丰速运', tracking: 'SF102077391', shelf: 'A-02-01', quantity: 2, notes: '' },
  },
  {
    id: 'SP-2039', name: '磁吸理线扣', supplier: '深圳启物制造', spec: '雾黑色 · 6 件装', quantity: 6,
    qrToken: '60c76537-3442-473c-8fb6-2834f9e59a8e', submitterId: 'buyer', createdAt: '2026-11-29T06:00:00Z',
    quality: verifiedQuality, pricing: { market: 19.9, verified: 13.5, notes: '', completed: true },
  },
  {
    id: 'SP-2042', name: '便携收纳袋', supplier: '示例工厂', spec: '松石绿 · S', quantity: 12,
    qrToken: '01d103d9-5ef4-4ea5-be5b-059e10077a46', submitterId: 'buyer', createdAt: '2026-12-02T00:00:00Z',
    quality: verifiedQuality, pricing: { market: 35, verified: 28, notes: '', completed: true },
    product: {
      decisions: [{ outcome: 'confirmed', reason: '产品会确认进入订货准备', actor: 'admin', at: '2026-12-02T00:30:00Z' }],
      confirmation: {
        basic: { values: { name: '便携收纳袋', supplier: '示例工厂', spec: '松石绿 · S' }, actor: 'admin', at: '2026-12-02T01:00:00Z' },
        warehouse: { values: { warehouse: '样品仓' }, actor: 'admin', at: '2026-12-02T01:00:00Z' },
        sales: { values: { leadTime: '20 天', moq: '100 件', channel: '自营店' }, actor: 'admin', at: '2026-12-02T01:00:00Z' },
      },
    },
  },
];
