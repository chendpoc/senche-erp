import { buildFormSubmission, parseSchema, type FormSchema, type ScalarField } from '../../../apps/miniprogram/utils/form-schema.ts';
import { id, object, requireThat, text, WorkflowError } from './definition.ts';

const phases = ['awaitingReceipt', 'awaitingStock', 'needsReview', 'stocked'] as const;
const commands = ['registerOnsiteReceipt', 'confirmOnsiteStock'] as const;
const receiptDecisions = ['verified', 'partial', 'unknown'] as const;
const maxQuantity = 10_000;

export type OnsitePhase = typeof phases[number];
export type OnsiteCommand = typeof commands[number];
type ReceiptDecision = typeof receiptDecisions[number];
type ShelfOption = { label: string; value: string };
type OnsiteNode = { id: string; title: string; phase: OnsitePhase };
export type OnsiteAction = {
  id: string;
  fromNodeId: string;
  title: string;
  roles: ['admin'];
  form: FormSchema;
  command: OnsiteCommand;
  nextNodeId: string;
  reviewNodeId?: string;
};
export type OnsiteRelease = {
  schemaVersion: 1;
  scenario: 'onsite';
  initialNodeId: string;
  nodes: OnsiteNode[];
  actions: OnsiteAction[];
};
export type OnsiteActionValues =
  | { receiptDecision: ReceiptDecision; receivedQuantity?: number; note?: string }
  | { stockQuantity: number; shelfId: string; note?: string };

function option<T extends string>(value: unknown, choices: readonly T[], message: string) {
  const matching = choices.find(choice => choice === value);
  requireThat(matching, message);
  return matching;
}

function shape(input: unknown, allowed: string[]) {
  const value = object(input);
  requireThat(Object.keys(value).every(key => allowed.includes(key)), '配置包含未支持的字段。');
  return value;
}

function rows(input: unknown, min: number, max: number, label: string) {
  requireThat(Array.isArray(input) && input.length >= min && input.length <= max, `${label}需配置 ${min} 至 ${max} 项。`);
  return input;
}

function actionForm(input: unknown, command: OnsiteCommand): FormSchema {
  let form: FormSchema;
  try {
    form = parseSchema(input);
  } catch (error) {
    throw new WorkflowError(error instanceof Error ? error.message : '现场办理表单无效。');
  }
  const receipt = command === 'registerOnsiteReceipt';
  const quantityKey = receipt ? 'receivedQuantity' : 'stockQuantity';
  const choiceKey = receipt ? 'receiptDecision' : 'shelfId';
  requireThat(form.fields.every(field => [choiceKey, quantityKey, 'note'].includes(field.key)), '表单包含该业务命令不支持的字段。');
  const quantity = form.fields.find(field => field.key === quantityKey);
  const choice = form.fields.find(field => field.key === choiceKey);
  const note = form.fields.find(field => field.key === 'note');
  const minimum = receipt ? 0 : 1;
  requireThat(quantity?.type === 'number' && quantity.required !== receipt
    && (quantity.min === undefined || quantity.min <= minimum)
    && (quantity.max === undefined || quantity.max >= maxQuantity),
  receipt ? '实收量需使用可留空的数字字段，允许 0 至 10000 件。' : '入库量需使用必填数字字段，允许 1 至 10000 件。');
  requireThat(choice?.type !== 'repeat' && choice?.required
    && (receipt ? (choice.type === 'select' || choice.type === 'radio')
      && choice.options?.length === receiptDecisions.length && receiptDecisions.every(value => choice.options?.some(item => item.value === value))
      : choice.type === 'select'),
  receipt ? '收样结果必须提供已核对、部分合格和数量未确认三个必填选项。' : '货位必须使用必填下拉字段。');
  requireThat(!note || note.type === 'text' || note.type === 'textarea', '备注需使用文本字段。');
  return { ...form, fields: form.fields.map(field => field.key === quantityKey ? { ...quantity, min: minimum, max: maxQuantity } : field) };
}

export function parseOnsiteRelease(input: unknown): OnsiteRelease {
  const value = shape(input, ['schemaVersion', 'scenario', 'initialNodeId', 'nodes', 'actions']);
  requireThat(value.schemaVersion === 1 && value.scenario === 'onsite', '现场流程发布版本无效。');
  const nodes: OnsiteNode[] = rows(value.nodes, 4, 24, '现场节点').map(input => {
    const node = shape(input, ['id', 'title', 'phase']);
    return { id: id(node.id), title: text(node.title, 80), phase: option(node.phase, phases, '现场办理节点类型无效。') };
  });
  const nodeMap = new Map(nodes.map(node => [node.id, node]));
  requireThat(nodeMap.size === nodes.length, '现场办理节点标识重复。');
  const initialNodeId = id(value.initialNodeId);
  requireThat(nodeMap.get(initialNodeId)?.phase === 'awaitingReceipt', '现场流程须从待管理员收样开始。');

  const actions: OnsiteAction[] = rows(value.actions, 2, 24, '现场办理动作').map(input => {
    const action = shape(input, ['id', 'fromNodeId', 'title', 'roles', 'form', 'command', 'nextNodeId', 'reviewNodeId']);
    const command = option(action.command, commands, '现场办理命令不受支持。');
    requireThat(Array.isArray(action.roles) && action.roles.length === 1 && action.roles[0] === 'admin', '现场收样和入库仅管理员可办理。');
    const fromNodeId = id(action.fromNodeId);
    const nextNodeId = id(action.nextNodeId);
    const receipt = command === 'registerOnsiteReceipt';
    requireThat(nodeMap.get(fromNodeId)?.phase === (receipt ? 'awaitingReceipt' : 'awaitingStock')
      && nodeMap.get(nextNodeId)?.phase === (receipt ? 'awaitingStock' : 'stocked'), '办理动作的起始或完成节点与业务命令不符。');
    const reviewNodeId = receipt ? id(action.reviewNodeId) : undefined;
    requireThat(receipt ? nodeMap.get(reviewNodeId!)?.phase === 'needsReview' : action.reviewNodeId === undefined, '收样异常须进入待核对节点。');
    return { id: id(action.id), fromNodeId, title: text(action.title, 80), roles: ['admin'], form: actionForm(action.form, command),
      command, nextNodeId, ...(reviewNodeId ? { reviewNodeId } : {}) };
  });
  requireThat(new Set(actions.map(action => action.id)).size === actions.length, '现场办理动作标识重复。');

  const reached = new Set<string>();
  const visit = (nodeId: string) => {
    if (reached.has(nodeId)) return;
    reached.add(nodeId);
    const outgoing = actions.filter(action => action.fromNodeId === nodeId);
    const phase = nodeMap.get(nodeId)?.phase;
    requireThat((phase !== 'awaitingReceipt' && phase !== 'awaitingStock') || outgoing.length, '待收样或待入库节点缺少可办理动作。');
    outgoing.forEach(action => {
      visit(action.nextNodeId);
      if (action.reviewNodeId) visit(action.reviewNodeId);
    });
  };
  visit(initialNodeId);
  requireThat(reached.size === nodes.length, '现场流程包含不可达节点。');
  const release: OnsiteRelease = { schemaVersion: 1, scenario: 'onsite', initialNodeId, nodes, actions };
  requireThat(new TextEncoder().encode(JSON.stringify(release)).length <= 60_000, '现场流程和表单合计不能超过 60 KB。');
  return release;
}

export function onsiteFormForShelves(action: OnsiteAction, options: readonly ShelfOption[]): FormSchema {
  if (action.command !== 'confirmOnsiteStock') return action.form;
  return { ...action.form, fields: action.form.fields.map(field => field.key === 'shelfId' && field.type === 'select'
    ? { ...field, options: [...options] } : field) };
}

export function parseOnsiteActionValues(action: OnsiteAction, input: unknown, shelves: readonly ShelfOption[] = []): OnsiteActionValues {
  const form = onsiteFormForShelves(action, shelves);
  const source = shape(input, form.fields.map(field => field.key));
  const parsed = buildFormSubmission(form, source);
  requireThat(parsed.submission, Object.values(parsed.errors ?? {})[0] ?? '表单值无效。');
  const values = parsed.submission.values;
  const note = values.note === undefined ? undefined : text(values.note, 240, true);
  if (action.command === 'registerOnsiteReceipt') {
    const receiptDecision = option(values.receiptDecision, receiptDecisions, '请选择收样结果。');
    const receivedQuantity = values.receivedQuantity;
    requireThat(receivedQuantity === undefined || typeof receivedQuantity === 'number' && Number.isSafeInteger(receivedQuantity), '实收量须为整件。');
    requireThat(receiptDecision !== 'unknown' || receivedQuantity === undefined, '数量未知时请留空实收量。');
    requireThat(receiptDecision !== 'verified' || receivedQuantity !== undefined, '请填写已核对的实收量。');
    return { receiptDecision, ...(receivedQuantity === undefined ? {} : { receivedQuantity }), ...(note ? { note } : {}) };
  }
  const stockQuantity = values.stockQuantity;
  requireThat(typeof stockQuantity === 'number' && Number.isSafeInteger(stockQuantity), '入库量须为整件。');
  return { stockQuantity, shelfId: id(values.shelfId), ...(note ? { note } : {}) };
}

function field(key: string, label: string, settings: Pick<ScalarField, 'type' | 'required'> & Partial<ScalarField>): ScalarField {
  return { id: key, key, label, width: 'full', ...settings };
}

export function createDefaultOnsiteRelease(): OnsiteRelease {
  return parseOnsiteRelease({
    schemaVersion: 1, scenario: 'onsite', initialNodeId: 'awaiting-receipt',
    nodes: [
      { id: 'awaiting-receipt', title: '待管理员收样', phase: 'awaitingReceipt' },
      { id: 'awaiting-stock', title: '已收样，未入库', phase: 'awaitingStock' },
      { id: 'needs-review', title: '待核对', phase: 'needsReview' },
      { id: 'stocked', title: '已入库', phase: 'stocked' },
    ],
    actions: [
      { id: 'register-receipt', fromNodeId: 'awaiting-receipt', title: '登记收样', roles: ['admin'],
        command: 'registerOnsiteReceipt', nextNodeId: 'awaiting-stock', reviewNodeId: 'needs-review',
        form: { schemaVersion: 1, id: 'onsite-receipt', title: '登记收样', description: '核对批次实收量，登记后库存保持原数量。',
          fields: [
            field('receiptDecision', '收样核对结果', { type: 'select', required: true, options: [
              { label: '实收数量已核对', value: 'verified' }, { label: '部分合格，待核对', value: 'partial' },
              { label: '实收数量未确认', value: 'unknown' },
            ] }),
            field('receivedQuantity', '实收数量', { type: 'number', required: false }),
            field('note', '备注', { type: 'textarea', required: false }),
          ],
        },
      },
      { id: 'confirm-stock', fromNodeId: 'awaiting-stock', title: '确认入库', roles: ['admin'],
        command: 'confirmOnsiteStock', nextNodeId: 'stocked',
        form: { schemaVersion: 1, id: 'onsite-stock', title: '确认入库', description: '选择货位并确认整批已核对的实收件数。',
          fields: [
            field('stockQuantity', '入库数量', { type: 'number', required: true }),
            field('shelfId', '货位', { type: 'select', required: true, options: [{ label: '从仓库有效货位选择', value: 'warehouse-shelves' }] }),
            field('note', '备注', { type: 'textarea', required: false }),
          ],
        },
      },
    ],
  });
}
