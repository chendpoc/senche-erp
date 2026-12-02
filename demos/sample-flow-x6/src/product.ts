import { actors, canRead, progress, type Actor, type Sample } from './sample.ts';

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
type Versioned<T> = { draft?: T; revisions: Revision<T>[] };
type RetentionRecord = { [K in RetentionModule]?: Versioned<ModuleValues[K]> };

type FieldDefinition = { key: string; label: string; required?: boolean; multiline?: boolean };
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
type ConfirmationValues = Record<string, string>;
type ConfirmationRecord = Partial<Record<ConfirmationForm, { values: ConfirmationValues; actor: Actor['id']; at: string }>>;
export const confirmationGroups = Object.keys(confirmationForms) as ConfirmationForm[];

export function confirmationComplete(sample: Sample, form: ConfirmationForm) {
  const record = sample.product?.confirmation?.[form];
  return Boolean(record && confirmationForms[form].fields.every(field =>
    !('required' in field && field.required) || record.values[field.key]?.trim()));
}

export function confirmationProgress(sample: Sample) {
  return confirmationGroups.filter(form => confirmationComplete(sample, form)).length;
}

export type ProductRecord = { decisions: Decision[]; retention?: RetentionRecord; confirmation?: ConfirmationRecord };
const emptyValues: ModuleValues = {
  costing: { rows: [], notes: '' }, testing: { rows: [], notes: '' }, design: { drawings: [], notes: '' },
};

export function productPhase(sample: Sample): 'reviewing' | 'pending' | Outcome {
  return sample.product?.decisions.at(-1)?.outcome ?? (progress(sample).ready ? 'pending' : 'reviewing');
}

export function productLabel(sample: Sample) {
  const phase = productPhase(sample);
  if (phase === 'reviewing') return '审核中';
  if (phase === 'pending') return '待产品决策';
  return outcomeLabels[phase];
}

export function recordDecision(sample: Sample, actor: Actor, outcome: Outcome, reason: string): Sample {
  const phase = productPhase(sample);
  const allowed = phase === 'pending' || (phase === 'retained' && outcome !== 'retained');
  if (actor.role !== 'admin' || !allowed || !Object.hasOwn(outcomeLabels, outcome)) throw new Error('当前状态或角色无法记录该决策。');
  const note = reason.trim();
  if (outcome === 'eliminated' && !note) throw new Error('请填写淘汰原因。');
  return {
    ...sample,
    product: {
      ...sample.product,
      decisions: [...sample.product?.decisions ?? [], { outcome, reason: note, actor: actor.id, at: new Date().toISOString() }],
    },
  };
}

const moduleRole: Record<RetentionModule, Actor['role']> = { costing: 'admin', testing: 'quality', design: 'designer' };
export const moduleRoleNames = { costing: '管理员', testing: '品控专员', design: '设计专员' };

export function canEditModule(sample: Sample, actor: Actor, module: RetentionModule) {
  return productPhase(sample) === 'retained' && canRead(actor, sample) && actor.role === moduleRole[module];
}

export function readModule<K extends RetentionModule>(sample: Sample, module: K): Versioned<ModuleValues[K]> {
  return sample.product?.retention?.[module] ?? { revisions: [] };
}

export function freshModule<K extends RetentionModule>(module: K): ModuleValues[K] {
  return structuredClone(emptyValues[module]);
}

function writeModule<K extends RetentionModule>(sample: Sample, module: K, state: Versioned<ModuleValues[K]>): Sample {
  return {
    ...sample, product: {
      decisions: sample.product?.decisions ?? [],
      ...sample.product, retention: { ...sample.product?.retention, [module]: state },
    },
  };
}

export function reviseModule<K extends RetentionModule>(sample: Sample, actor: Actor, module: K): Sample {
  if (!canEditModule(sample, actor, module)) throw new Error('当前状态或角色无法编辑此模块。');
  const state = readModule(sample, module);
  const latest = state.revisions.at(-1);
  if (state.draft || !latest) throw new Error('当前没有可修订的锁定版本。');
  return writeModule(sample, module, { ...state, draft: structuredClone(latest.value) });
}

export function scaledValue(raw: string, places: 2 | 3): number | null {
  const pattern = places === 2 ? /^\d{1,7}(?:\.\d{1,2})?$/ : /^\d{1,7}(?:\.\d{1,3})?$/;
  if (!pattern.test(raw.trim())) return null;
  const [whole, fraction = ''] = raw.trim().split('.');
  return Number(whole) * 10 ** places + Number(fraction.padEnd(places, '0'));
}

export function bomAmount(line: BomLine): number | null {
  const unit = scaledValue(line.price, 2);
  const usage = scaledValue(line.usage, 3);
  if (unit === null || usage === null) return null;
  const cents = (BigInt(unit) * BigInt(usage) + 500n) / 1000n;
  return cents > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(cents);
}

export function costs(row: CostRow) {
  const material = row.bom.reduce((sum, line) => sum + (bomAmount(line) ?? 0), 0);
  return { material, total: material + (scaledValue(row.labor, 2) ?? 0) + (scaledValue(row.overhead, 2) ?? 0) };
}

function validateModule<K extends RetentionModule>(module: K, data: ModuleValues[K]) {
  if (module === 'costing') {
    const value = data as ModuleValues['costing'];
    if (!value.rows.length || value.rows.some((row) => !row.variant.trim() || !row.bom.length ||
      scaledValue(row.labor, 2) === null || scaledValue(row.overhead, 2) === null ||
      row.bom.some((line) => !line.material.trim() || !line.unit.trim() ||
        (scaledValue(line.usage, 3) ?? 0) <= 0 || bomAmount(line) === null) ||
      !Number.isSafeInteger(costs(row).total))) throw new Error('锁定前请补全每个成品方案、成本金额和对应 BOM 明细。');
  } else if (module === 'testing') {
    const value = data as ModuleValues['testing'];
    if (!value.rows.length || value.rows.some((row) => !row.scope.trim() || scaledValue(row.price, 2) === null)) {
      throw new Error('锁定前请填写检测项目范围和有效的人民币价格。');
    }
  } else {
    const value = data as ModuleValues['design'];
    if (!value.drawings.length || value.drawings.some((drawing) => !drawing.id || !drawing.name.trim())) {
      throw new Error('锁定前请至少上传一张设计图。');
    }
  }
}

export function submitModule<K extends RetentionModule>(
  sample: Sample, actor: Actor, module: K, value: ModuleValues[K], lock: boolean,
): Sample {
  if (!canEditModule(sample, actor, module)) throw new Error('当前状态或角色无法编辑此模块。');
  const state = readModule(sample, module);
  if (state.revisions.length && !state.draft) throw new Error('当前版本已锁定，请先新建修订。');
  if (!lock) return writeModule(sample, module, { ...state, draft: structuredClone(value) });
  validateModule(module, value);
  const revision = {
    version: state.revisions.length + 1, value: structuredClone(value), actor: actor.id, at: new Date().toISOString(),
  };
  return writeModule(sample, module, { revisions: [...state.revisions, revision] });
}

export function canEditConfirmation(sample: Sample, actor: Actor, form: ConfirmationForm) {
  if (!canRead(actor, sample) || productPhase(sample) !== 'confirmed') return false;
  if (form !== 'buyer') return actor.role === 'admin';
  const buyerSubmitted = actors.find((person) => person.id === sample.submitterId)?.role === 'buyer';
  return buyerSubmitted ? actor.id === sample.submitterId && actor.role === 'buyer' : actor.role === 'admin';
}

export function confirmationValues(sample: Sample, form: ConfirmationForm): ConfirmationValues {
  const recorded = sample.product?.confirmation?.[form]?.values;
  if (recorded) return recorded;
  if (form === 'basic') return { name: sample.name, supplier: sample.supplier, spec: sample.spec };
  if (form === 'logistics' && sample.receipt) return { carrier: sample.receipt.carrier, tracking: sample.receipt.tracking };
  if (form === 'warehouse' && sample.receipt) return { shelf: sample.receipt.shelf };
  return {};
}

export function saveConfirmation(sample: Sample, actor: Actor, form: ConfirmationForm, data: FormData): Sample {
  if (!canEditConfirmation(sample, actor, form)) throw new Error('当前状态或角色无法编辑此表单。');
  const fields: FieldDefinition[] = confirmationForms[form].fields;
  const values = Object.fromEntries(fields.map((field) => [field.key, String(data.get(field.key) ?? '').trim()]));
  const missing = fields.find((field) => field.required && !values[field.key]);
  if (missing) throw new Error(`请填写${missing.label}。`);
  return {
    ...sample, product: {
      ...sample.product,
      decisions: sample.product?.decisions ?? [],
      confirmation: {
        ...sample.product?.confirmation, [form]: { values, actor: actor.id, at: new Date().toISOString() },
      },
    },
  };
}
