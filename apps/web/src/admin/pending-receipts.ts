import { receiptLabel } from '@senche/constants';
import type { Receipt } from './model.ts';

export type Batch = Receipt & { sample_id: string; received_at: string };

export async function pendingReceipts(
  sampleId: string,
  read: (after?: string) => Promise<Batch[]>,
) {
  const rows: Batch[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  for (;;) {
    const page = await read(after);
    for (const row of page) {
      if (seen.has(row.id)) throw new Error('批次列表已变化，请刷新');
      seen.add(row.id);
      if (row.sample_id === sampleId && (row.state === 'pending' || row.state === 'late')) {
        rows.push(row);
      }
    }
    if (page.length < 200) return rows;
    after = page[page.length - 1].id;
  }
}

export function batchStatus(row: Pick<Receipt, 'state' | 'inspections'>) {
  return receiptLabel(row.state, row.inspections ? (row.inspections.at(-1)?.outcome ?? '') : null);
}

export function batchLabel(row: Batch) {
  const when = new Date(row.received_at).toLocaleString('zh-CN', { hour12: false });
  const state = batchStatus(row);
  return `${state} · ${row.quantity} 件 · ${when} · ${row.id.slice(-8)}`;
}

export function inboundBlocker(
  status: 'draft' | 'pending' | 'approved' | undefined,
  batch: Pick<Receipt, 'inspections'> | undefined,
  canApprove: boolean,
) {
  if (status === 'pending' && !canApprove) return '首次入库需由有审核权的管理员办理';
  if (status !== 'pending' && status !== 'approved') return '无法核对入库审核状态，请刷新';
  if (batch && !batch.inspections) return '无法核对本批质检记录';
  const outcome = batch?.inspections?.at(-1)?.outcome;
  if (outcome === 'failed') return '本批质检不合格，请复检或关单';
  if (outcome === 'closed') return '本批已关单';
  if (batch && outcome !== 'passed') return '请先完成本批质检';
  return '';
}
