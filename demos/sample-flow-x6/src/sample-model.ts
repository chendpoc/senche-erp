export const actors = [
  { id: 'admin', role: 'admin', name: '仓储管理员', initials: '管' },
  { id: 'quality', role: 'quality', name: '品控专员', initials: '品' },
  { id: 'buyer', role: 'buyer', name: '买手 · 林悦', initials: '林' },
  { id: 'designer', role: 'designer', name: '设计专员', initials: '设' },
  { id: 'other-buyer', role: 'buyer', name: '买手 · 周宁', initials: '周' },
  { id: 'order-reviewer', role: 'reviewer', name: '订货审核专员', initials: '审' },
] as const;

export type Actor = typeof actors[number];
export type SampleInfo = { name: string; supplier: string; spec: string; quantity: number };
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

export const orderStages = {
  draft: '草稿', returned: '已退回', pending: '待审核', approved: '待下单', placed: '已下单',
} as const;
type OrderStage = keyof typeof orderStages;
export const currencies = { CNY: '人民币', USD: '美元', EUR: '欧元' } as const;
export type Currency = keyof typeof currencies;

export type OrderFields = {
  factory: string;
  quantity: string;
  unitPrice: string;
  currency: string;
  delivery: string;
  contract: string;
};
type OrderEvent = { action: 'submitted' | 'returned' | 'approved' | 'placed' | 'note'; at: string; actor: Actor['id']; note?: string; values?: OrderFields };
type OrderNotice = { at: string; recipient: string; message: string };
export type OrderRecord = {
  id: string;
  spec: string;
  values: OrderFields;
  stage: OrderStage;
  events: OrderEvent[];
  notices: OrderNotice[];
};
export type SampleOrder = { id: string; records: OrderRecord[] };

export const outcomeLabels = { retained: '留样', confirmed: '确认', eliminated: '淘汰' } as const;
export type Outcome = keyof typeof outcomeLabels;
type Decision = { outcome: Outcome; reason: string; actor: Actor['id']; at: string };

export const moduleLabels = { costing: '核价细则', testing: '品控深度核查', design: '设计' } as const;
export type RetentionModule = keyof typeof moduleLabels;
export type BomLine = { id: string; material: string; unit: string; usage: string; price: string };
export type CostRow = { id: string; variant: string; labor: string; overhead: string; bom: BomLine[] };
export type TestRow = { id: string; scope: string; standard: string; price: string };
export type Drawing = { id: string; name: string; note: string };
export type ModuleValues = {
  costing: { rows: CostRow[]; notes: string };
  testing: { rows: TestRow[]; notes: string };
  design: { drawings: Drawing[]; notes: string };
};
type Revision<T> = { version: number; value: T; actor: Actor['id']; at: string };
export type Versioned<T> = { draft?: T; revisions: Revision<T>[] };
type RetentionRecord = { [K in RetentionModule]?: Versioned<ModuleValues[K]> };

export type FieldDefinition = { key: string; label: string; required?: boolean; multiline?: boolean };
export type ConfirmationDefinition = { label: string; fields: FieldDefinition[] };
export const confirmationForms = {
  basic: { label: '基础信息', fields: [
    { key: 'name', label: '商品名称', required: true }, { key: 'supplier', label: '供应商', required: true },
    { key: 'spec', label: '规格型号', required: true }, { key: 'sku', label: '商品编码' },
  ] },
  logistics: { label: '物流信息', fields: [
    { key: 'carrier', label: '承运商', required: true }, { key: 'tracking', label: '运单号' },
    { key: 'package', label: '包装尺寸与重量' }, { key: 'notes', label: '运输要求', multiline: true },
  ] },
  warehouse: { label: '仓储信息', fields: [
    { key: 'warehouse', label: '存放仓库', required: true }, { key: 'shelf', label: '货架位置' },
    { key: 'conditions', label: '仓储要求', multiline: true },
  ] },
  sales: { label: '生产销售信息', fields: [
    { key: 'leadTime', label: '生产交期', required: true }, { key: 'moq', label: '最小起订量', required: true },
    { key: 'channel', label: '销售渠道', required: true }, { key: 'pricing', label: '目标售价与币种' },
  ] },
  buyer: { label: '买手补充', fields: [
    { key: 'recommendation', label: '选品建议', required: true, multiline: true },
    { key: 'notes', label: '风险与跟进事项', multiline: true },
  ] },
} satisfies Record<string, ConfirmationDefinition>;

export type ConfirmationForm = keyof typeof confirmationForms;
export type ConfirmationValues = Record<string, string>;
type ConfirmationRecord = Partial<Record<ConfirmationForm, { values: ConfirmationValues; actor: Actor['id']; at: string }>>;
export type ProductRecord = { decisions: Decision[]; retention?: RetentionRecord; confirmation?: ConfirmationRecord };
