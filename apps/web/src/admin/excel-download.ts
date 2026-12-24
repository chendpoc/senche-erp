import { request, readFile, saveDownload } from '../request/admin-api.ts';
export async function downloadWorkbook(
  body:
    | { kind: 'template'; sampleIds: string[] }
    | {
        kind: 'archive';
        scope: 'all' | 'filtered' | 'selected';
        format: 'xlsx' | 'zip';
        sampleIds?: string[];
        filters?: object;
      },
) {
  if (body.sampleIds && !body.sampleIds.length) return;
  if (body.kind === 'archive') {
    const { blob, name } = await readFile('excel/export', {}, '样品档案.' + body.format, body);
    return saveDownload(blob, name);
  }
  const result = await request<{ url: string; fileName: string }>('excel/export', {
    method: 'POST',
    body,
  });
  const link = document.createElement('a');
  link.href = result.url;
  link.download = result.fileName;
  link.click();
}
