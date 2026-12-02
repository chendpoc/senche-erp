import type { FlowNode } from '../flow.ts';
import { currencies } from '../orders.ts';
import { confirmationForms, confirmationGroups, outcomeLabels, type ConfirmationDefinition } from '../product.ts';
import { qualityLabels } from '../sample.ts';
import type { DetailField, DesignerField, FormSchema, ScalarField, ScalarType } from './schema.ts';

type Settings = Partial<Pick<ScalarField, 'required' | 'width' | 'placeholder' | 'options' | 'min'>>;

function field(key: string, label: string, type: ScalarType = 'text', settings: Settings = {}): ScalarField {
  return { id: key, key, label, type, required: true, width: 'full', ...settings };
}

function table(key: string, label: string, columns: ScalarField[]): DetailField {
  return { id: key, key, label, type: 'repeat', required: true, width: 'full', columns };
}

function template(id: string, title: string, description: string, fields: DesignerField[]): FormSchema {
  return { schemaVersion: 1, id, title, description, fields };
}

const choices = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));
const notes = () => field('notes', '补充说明', 'textarea', { required: false });

const sampleIntake = template('sample-intake', '样品提交', '填写样品基本信息。系统记录提交人并生成样品编号和样品码。', [
  field('name', '样品名称', 'text', { placeholder: '输入样品名称' }),
  field('supplier', '供应商', 'text', { placeholder: '输入供应商名称' }),
  field('spec', '规格', 'text', { placeholder: '填写颜色、尺寸或规格' }),
  field('quantity', '数量', 'number', { min: 1 }),
]);
const receipt = template('sample-receipt', '样品入库登记', '确认实物到仓。实收数量须为正整数，且不得大于样品提交量。入库后可查看实收记录。', [
  field('carrier', '物流公司', 'text', { width: 'half' }),
  field('tracking', '运单号', 'text', { width: 'half' }),
  field('shelf', '货架位置', 'text', { width: 'half' }),
  field('quantity', '实收数量', 'number', { width: 'half', min: 1 }),
  notes(),
]);
const auditStatus = { pending: '待完成', complete: '已完成' };
const audit = template('sample-audit-checklist', '样品审核清单', '系统根据品控和核价办理结果显示完成状态。节点中的清单供查看。', [
  field('qualityStatus', '品控资质审核', 'select', { options: choices(auditStatus), required: false }),
  field('pricingStatus', '核价', 'select', { options: choices(auditStatus), required: false }),
]);
const qualityReport = template('quality-review', '样品品控报告', '可先保存进度。完成品控需要将资质审核设为已完成，并填写产能和生产资质。', [
  field('qualification', '供应商资质审核', 'select', { options: choices(qualityLabels) }),
  field('capacity', '产能', 'text', { placeholder: '如：20,000 件 / 月' }),
  field('credentials', '生产资质', 'textarea', { placeholder: '录入已核验的证照和资质' }),
  notes(),
]);
const pricing = template('sample-pricing', '样品核价', '记录市场报价和核定报价。保存进度时可分次填写，完成核价时两项均需填有效的人民币金额。', [
  field('market', '市场报价（¥）', 'number', { min: 0, width: 'half' }),
  field('verified', '核定报价（¥）', 'number', { min: 0, width: 'half' }),
  notes(),
]);
const decisionFields = (labels: Record<string, string>) => [
  field('outcome', '决策结果', 'radio', { options: choices(labels) }),
  field('reason', '决策说明', 'textarea', { required: false, placeholder: '选择淘汰时必填淘汰原因' }),
];
const decision = template('product-decision', '产品决策', '品控与核价均完成后记录留样、确认或淘汰。选择淘汰时必须填写淘汰原因。', decisionFields(outcomeLabels));
const retainedDecision = template('retained-decision', '留样后决策', '为留样样品记录确认或淘汰。选择淘汰时必须填写淘汰原因。', decisionFields({
  confirmed: outcomeLabels.confirmed, eliminated: outcomeLabels.eliminated,
}));
const costing = template('retained-costing', '留样核价细则', '成品方案和对应 BOM 用两张明细表查看。小计、材料成本和成品单位成本由业务面板计算。锁定前须填写每个成品方案及对应 BOM。', [
  table('rows', '成品方案', [
    field('variant', '成品规格 / 方案'),
    field('labor', '人工（¥）', 'number', { min: 0 }),
    field('overhead', '制造杂费（¥）', 'number', { min: 0 }),
  ]),
  table('bom', 'BOM 明细', [
    field('variant', '对应成品方案'),
    field('material', '物料 / 费用项'),
    field('unit', '单位'),
    field('usage', '单件用量', 'number', { min: 0.001 }),
    field('price', '单价（¥）', 'number', { min: 0 }),
  ]),
  notes(),
]);
const testing = template('testing-cost', '检测项目报价', '逐项记录检测范围、检测依据和价格。检测费用合计由业务面板计算。锁定前须填写项目范围和有效报价。', [
  table('items', '检测明细', [
    field('scope', '检测项目范围'),
    field('standard', '检测依据 / 标准', 'text', { required: false }),
    field('price', '项目价格（¥）', 'number', { min: 0 }),
  ]),
  notes(),
]);
const design = template('retained-design', '留样设计图', '记录设计图及变更说明。锁定版本前至少上传一张设计图，业务面板管理图片和版本。', [
  table('drawings', '设计图', [
    field('image', '设计图', 'file'),
    field('note', '图片说明', 'text', { required: false }),
  ]),
  notes(),
]);
const decisionRecord = (outcome: 'confirmed' | 'eliminated') => [
  field('outcome', '决策结果', 'select', { options: choices({ [outcome]: outcomeLabels[outcome] }), required: false }),
  field('actor', '记录人', 'text', { required: false }),
  field('at', '记录时间', 'text', { required: false }),
  field('reason', outcome === 'eliminated' ? '淘汰原因' : '决策说明', 'textarea', { required: false }),
];
const confirmation = template('product-confirmation-record', '产品确认记录', '供查看的产品会确认结论。记录人和时间由系统保存。', decisionRecord('confirmed'));
const elimination = template('product-elimination-record', '淘汰记录', '供查看的淘汰结论。作出淘汰决策时须填写原因，记录人和时间由系统保存。', decisionRecord('eliminated'));

const details = confirmationGroups.map(group => {
  const definition: ConfirmationDefinition = confirmationForms[group];
  return template(`confirmation-${group}`, definition.label, '完善详细信息的分表。所有分表完成后才能发起订货。',
    definition.fields.map(({ key, label, multiline, required }) => field(key, label, multiline ? 'textarea' : 'text', { required: Boolean(required) })));
});

const order = template('order-entry', '订货登记', '用于首订和补订。系统根据数量和单价计算本次金额，合同链接须为 HTTP 或 HTTPS 地址。草稿可分次填写。', [
  field('factory', '工厂'),
  field('quantity', '数量', 'number', { min: 1, width: 'half' }),
  field('unitPrice', '单价', 'number', { min: 0.01, width: 'half' }),
  field('currency', '币种', 'select', { options: choices(currencies), width: 'half' }),
  field('delivery', '交期', 'date', { width: 'half' }),
  field('contract', '合同链接', 'text', { placeholder: 'https://…' }),
]);
const orderReview = template('order-review', '订货审核', '审核专员确认通过或退回修改。退回时必须填写审核意见。', [
  field('action', '审核结果', 'radio', { options: choices({ approve: '审核通过', return: '退回修改' }) }),
  field('note', '审核意见', 'textarea', { required: false, placeholder: '退回时必填' }),
]);
const orderFollowUp = template('order-follow-up', '订货跟进', '已下单后追加跟进说明，记录人和时间由系统保存。', [
  field('note', '跟进说明', 'textarea'),
]);

export const nodeForms: FormSchema[] = [
  sampleIntake, receipt, audit, qualityReport, pricing, decision, retainedDecision, costing, testing, design,
  confirmation, elimination, ...details, order, orderReview, orderFollowUp,
];

export const nodeFormIds: Record<FlowNode, readonly string[]> = {
  created: [sampleIntake.id],
  inbound: [receipt.id],
  received: [receipt.id],
  review: [audit.id],
  quality: [qualityReport.id],
  pricing: [pricing.id],
  decision: [decision.id],
  retained: [retainedDecision.id, costing.id, testing.id, design.id],
  confirmed: [confirmation.id],
  eliminated: [elimination.id],
  orderPrepare: details.map(form => form.id),
  orderDraft: [order.id, orderReview.id, orderFollowUp.id],
};
