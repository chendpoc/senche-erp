import { request } from '../request/admin-api.ts';
export async function downloadWorkbook(kind: 'ledger' | 'template', sampleIds?: string[]) {
  if (sampleIds && !sampleIds.length) return;
  const result = await request<{ url: string; fileName: string }>('excel/export', {
    method: 'POST',
    body: { kind, sampleIds },
  });
  const link = document.createElement('a');
  link.href = result.url;
  link.download = result.fileName;
  link.click();
}
