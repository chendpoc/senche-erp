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

export function batchLabel(row: Batch) {
  const when = new Date(row.received_at).toLocaleString('zh-CN', { hour12: false });
  const state = row.state === 'late' ? '补到' : '待入库';
  return `${state} · ${row.quantity} 件 · ${when} · ${row.id.slice(-8)}`;
}
