import type { z } from 'zod';
import { fail, type Values } from '../flow-fields.ts';
import { selectionDefinitionId, specialistKeys } from '../flow-preset.ts';
import { denied } from '../rbac-access.ts';
import type { Context } from './context.ts';
import type { operation } from './policy.ts';

type Command = z.infer<typeof operation>;

const conclusionFields: Record<string, string> = {
  N6C_QC_AUDIT: 'qc_passed',
  N6D_DESIGN: 'design_confirmed',
};

export function canSkip(c: Context, key: string, roles: string[]) {
  const workbook = [...c.forms.values()].some((form) =>
    form.fields.some((field) => field.field_key === 'oa_contract_payment_days'));
  return (
    !workbook &&
    c.instance.definition_id === selectionDefinitionId &&
    roles.includes('warehouse_manager') &&
    specialistKeys.includes(key) &&
    c.instance.state.activeNodes.includes(key) &&
    !c.instance.state.completedNodes.includes(key) &&
    c.values[conclusionFields[key]] !== 'no'
  );
}

export function checkSelectionCommand(c: Context, p: Command, roles: string[]) {
  if (c.instance.definition_id !== selectionDefinitionId) {
    if (p.skip || p.returnNodeKeys) denied();
    return;
  }
  const key = p.nodeKey;
  if (
    ['END_KEEP', 'N8_CEO_APPROVE', 'N4_CONFIRM_MEETING'].includes(key) &&
    !roles.includes('warehouse_manager')
  )
    denied();
  if (key === 'N2_WAREHOUSE_IN' && c.nodes.get(key)?.form_version_id?.startsWith('standard-sample-form/'))
    fail('INBOUND_REQUIRED', '请通过寄样入库办理');
  const field = conclusionFields[key];
  if (
    field &&
    c.values[field] === 'no' &&
    Object.hasOwn(p.payload, field) &&
    !['no', 'yes'].includes(String(p.payload[field]))
  )
    fail('INVALID_ARGUMENT', '不合格结论须先处理');
  if (key === 'N6B_PRICING_BOM' && p.actionType === 'submit' &&
      [...c.forms.values()].some((form) => form.fields.some((field) => field.field_key === 'oa_contract_payment_days')) &&
      !c.instance.state.completedNodes.includes('N6A_BUYER_DETAIL'))
    fail('SPECIALIST_INCOMPLETE', '请先完成买手 BOM 报价');
  if (p.skip) {
    if (!canSkip(c, key, roles) || p.actionType !== 'submit' || Object.keys(p.payload).length) denied();
    if (!p.comment) fail('COMMENT_REQUIRED', '跳过须填写原因');
  }
  if (p.returnNodeKeys && (key !== 'N7_EXEC_OFFICE' || p.actionType !== 'reject')) denied();
  if (c.instance.state.skippedNodes?.includes(key)) denied();
}

export function selectionNext(c: Context, p: Command, values: Values, next: string[]) {
  if (c.instance.definition_id !== selectionDefinitionId || !next.length) return next;
  const state = c.instance.state;
  const key = p.nodeKey;
  if (key === 'N2_WAREHOUSE_IN') return [];
  if (key === 'N1_SUBMIT' && state.completedNodes.includes('N2_WAREHOUSE_IN')) return ['N3_SAMPLE_AUDIT'];
  if (key === 'N7_EXEC_OFFICE' && p.actionType === 'reject') {
    const targets = new Set(p.returnNodeKeys);
    if (
      !targets.size ||
      [...targets].some((k) => !specialistKeys.includes(k) || !state.completedNodes.includes(k))
    )
      fail('INVALID_ARGUMENT', '请选择已齐套的专项');
    return [...targets];
  }
  if (p.actionType === 'reject' || p.skip) return next;
  const field = conclusionFields[key];
  if (field && values[field] === 'no') return [];
  if (key === 'END_KEEP' && !['selected', 'eliminated'].includes(String(p.payload.product_decision)))
    fail('INVALID_ARGUMENT', '请选择转定品或转淘汰');
  if (key === 'N8_CEO_APPROVE') {
    if (p.actionType !== 'approve' || !['order', 'decline'].includes(String(p.payload.order_decision)))
      denied();
    if (values.order_decision === 'decline' && !p.comment) fail('COMMENT_REQUIRED', '不批准须填写原因');
  }
  if (
    ['N7_EXEC_OFFICE', 'N8_CEO_APPROVE'].includes(key) &&
    !specialistKeys.every((k) => state.completedNodes.includes(k))
  )
    fail('SPECIALIST_INCOMPLETE', '请先完成全部专项');
  return next;
}
