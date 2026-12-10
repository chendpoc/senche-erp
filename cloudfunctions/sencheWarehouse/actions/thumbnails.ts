type ThumbnailRow = { images?: string[]; thumbnailUrl?: string };
type ThumbnailSnapshot = { samples: ThumbnailRow[]; archivedSamples: ThumbnailRow[] };
type ThumbnailOptions = {
  temporaryUrls?: (files: string[]) => Promise<string[]>;
  filePrefix: string;
  imageDirectory: string;
  report: (stage: string, error: unknown) => void;
};

export async function addThumbnails(snapshot: ThumbnailSnapshot, envId: string, { temporaryUrls, filePrefix, imageDirectory, report }: ThumbnailOptions) {
  const rows = [...snapshot.samples, ...snapshot.archivedSamples];
  const bucketPrefix = `cloud://${envId}.`;
  const canSign = envId && typeof temporaryUrls === 'function' && typeof filePrefix === 'string' &&
    filePrefix.startsWith(bucketPrefix) && /^[a-z0-9-]+\/$/.test(filePrefix.slice(bucketPrefix.length));
  const root = filePrefix + imageDirectory;
  const allowedPath = /^[a-f0-9]{64}\/(?:[a-f0-9-]{36}|direct\/[a-f0-9]{64}-[a-f0-9]{64})\.(?:jpg|png)$/;
  const signed = new Map();
  for (const row of rows) {
    row.thumbnailUrl = '';
    const file = row.images?.[0];
    if (canSign && typeof file === 'string' && file.startsWith(root) && allowedPath.test(file.slice(root.length))) {
      signed.set(file, '');
    }
  }
  // 微信云存储一次最多换取 50 个链接。单批失败时，其他批次和仓库列表仍可用。
  const files = [...signed.keys()];
  for (let offset = 0; offset < files.length; offset += 50) {
    const batch = files.slice(offset, offset + 50);
    try {
      const urls = await temporaryUrls!(batch);
      batch.forEach((file, index) => { if (urls[index]) signed.set(file, urls[index]); });
    } catch (error) {
      report('thumbnail_urls', error);
    }
  }
  for (const row of rows) row.thumbnailUrl = signed.get(row.images?.[0]) || '';
}
