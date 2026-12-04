import {
  parseOnsiteActionValues, parseOnsiteRelease,
} from '../../../cloudfunctions/sencheWarehouse/workflow/onsite-definition.ts';

export const onsiteTrialShelves = [{ value: 'test-shelf-a', label: '演示货位 A-01' }] as const;

export function trialOnsiteAction(release: unknown, actionId: string, role: string, batchQuantity: number, input: Record<string, unknown>) {
  const definition = parseOnsiteRelease(release);
  const action = definition.actions.find(item => item.id === actionId);
  if (!action) throw new Error('当前配置已找不到该动作。');
  if (!action.roles.some(allowed => allowed === role)) throw new Error('该角色可查看批次，不能提交这个动作。');
  if (!Number.isSafeInteger(batchQuantity) || batchQuantity < 1 || batchQuantity > 10_000) {
    throw new Error('模拟批次数量须为 1 至 10000 的整数。');
  }
  const values = parseOnsiteActionValues(action, input, onsiteTrialShelves);
  let nextNodeId = action.nextNodeId;
  let effect: string;
  if ('receiptDecision' in values) {
    const quantity = values.receivedQuantity;
    const needsReview = values.receiptDecision !== 'verified' || quantity !== batchQuantity;
    if (needsReview) nextNodeId = action.reviewNodeId!;
    effect = quantity === undefined ? '登记数量待核对，库存增加 0 件。'
      : `登记实收 ${quantity} 件${needsReview ? '并标记待核对' : ''}，库存增加 0 件。`;
  } else {
    if (values.stockQuantity !== batchQuantity) throw new Error('入库数量须等于整批已核对的实收量。');
    effect = `确认一次整批入库，库存增加 ${values.stockQuantity} 件。`;
  }
  return { nextNodeId, nextLabel: definition.nodes.find(node => node.id === nextNodeId)!.title, effect };
}
