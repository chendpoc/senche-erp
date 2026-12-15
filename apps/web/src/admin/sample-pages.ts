import type { Page, Sample } from './model.ts';

export async function samplePages(read: (page: number, pageSize: number) => Promise<Page<Sample>>) {
  const rows: Sample[] = [];
  const seen = new Set<string>();
  const size = 200;
  for (let page = 1; ; page++) {
    const result = await read(page, size);
    for (const row of result.rows) {
      if (seen.has(row.id)) throw new Error('样品列表已变化，请刷新');
      seen.add(row.id);
      rows.push(row);
    }
    if (result.hasMore === false || result.rows.length < size) return rows;
  }
}
