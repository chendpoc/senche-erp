const { uploadLimit } = require('../miniprogram_npm/@senche/constants/upload');
const MAX_ALBUM_BYTES = uploadLimit.samplePhotoBytes as number;
// The warehouse uploadImage handler accepts at most 512 KiB of decoded JPG or PNG.
const MAX_UPLOAD_BYTES = uploadLimit.legacySamplePhotoBytes as number;
const JPEG_PRESETS: [number, number][] = [[2400, 0.88], [2400, 0.76], [2000, 0.78], [1600, 0.78], [1280, 0.76], [1280, 0.64]];

type StatResult = { stats?: { size?: number } };
type ReadResult = { data?: string | ArrayBuffer };
type FileSystemManager = {
  stat(options: { path: string; success: (result: StatResult) => void; fail: (error: unknown) => void }): void;
  readFile(options: {
    filePath: string; encoding?: 'base64'; position?: number; length?: number;
    success: (result: ReadResult) => void; fail: (error: unknown) => void;
  }): void;
};
type PhotoImage = { width: number; height: number; src: string; onload?: () => void; onerror?: (error: unknown) => void };
type CanvasContext = {
  fillStyle: string;
  fillRect(x: number, y: number, width: number, height: number): void;
  drawImage(image: PhotoImage, x: number, y: number, width: number, height: number): void;
};
type PhotoCanvas = { width: number; height: number; createImage(): PhotoImage; getContext(type: '2d'): CanvasContext };
type CheckActive = (() => void) | undefined;

declare const wx: {
  getFileSystemManager(): FileSystemManager;
  canvasToTempFilePath(options: {
    canvas: PhotoCanvas; x: number; y: number; width: number; height: number;
    destWidth: number; destHeight: number; fileType: 'jpg'; quality: number;
    success: (result: { tempFilePath: string }) => void; fail: (error: unknown) => void;
  }): void;
};

async function fileSize(fs: FileSystemManager, path: string) {
  const size = await new Promise<number>((resolve, reject) => fs.stat({
    path, success: ({ stats }) => resolve(stats?.size ?? NaN), fail: reject,
  }));
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('invalid photo size');
  return size;
}

async function uploadEncoding(fs: FileSystemManager, path: string) {
  const encoding = await new Promise<string>((resolve, reject) => fs.readFile({
    filePath: path, encoding: 'base64', success: ({ data }) => resolve(typeof data === 'string' ? data : ''), fail: reject,
  }));
  if (!encoding) throw new Error('empty image');
  const padding = encoding.endsWith('==') ? 2 : Number(encoding.endsWith('='));
  const bytes = Math.floor(encoding.length * 3 / 4) - padding;
  // Check the file signature. A temp path may have no reliable extension.
  return bytes <= MAX_UPLOAD_BYTES && /^(?:\/9j\/|iVBORw0KGg[opqr])/.test(encoding) ? encoding : '';
}

function loadImage(canvas: PhotoCanvas, path: string) {
  return new Promise<PhotoImage>((resolve, reject) => {
    const image = canvas.createImage();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = path;
  });
}

function exportJpeg(canvas: PhotoCanvas, width: number, height: number, quality: number) {
  return new Promise<string>((resolve, reject) => wx.canvasToTempFilePath({
    canvas, x: 0, y: 0, width, height, destWidth: width, destHeight: height, fileType: 'jpg', quality,
    success: ({ tempFilePath }) => resolve(tempFilePath), fail: reject,
  }));
}

async function compressPhoto(fs: FileSystemManager, path: string, getCanvas: () => Promise<PhotoCanvas>, checkActive: CheckActive, direct: boolean) {
  const canvas = await getCanvas();
  try {
    checkActive?.();
    const image = await loadImage(canvas, path);
    if (!(image.width > 0 && image.height > 0)) throw new Error('invalid photo dimensions');
    // Each attempt renders from the original to avoid compounding JPEG artifacts.
    const presets = direct ? [[4096, 0.94], ...JPEG_PRESETS] : JPEG_PRESETS;
    for (const [longEdge, quality] of presets) {
      checkActive?.();
      const scale = Math.min(1, longEdge / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const output = await exportJpeg(canvas, canvas.width, canvas.height, quality);
      if (await fileSize(fs, output) <= (direct ? MAX_ALBUM_BYTES : MAX_UPLOAD_BYTES)) {
        if (direct) return output;
        const encoding = await uploadEncoding(fs, output);
        if (encoding) return encoding;
      }
    }
    throw new Error('no usable JPEG');
  } finally {
    canvas.width = 1;
    canvas.height = 1;
  }
}

async function preparePhoto(path: string, getCanvas: () => Promise<PhotoCanvas>, checkActive: CheckActive, direct: boolean) {
  const fs = wx.getFileSystemManager();
  const bytes = await fileSize(fs, path);
  if (bytes > MAX_ALBUM_BYTES) {
    throw Object.assign(new Error('照片超过 5 MB，请移除后选择 5 MB 以内的照片'), { photoCode: 'IMAGE_SIZE' });
  }
  checkActive?.();
  if (direct) {
    const header = new Uint8Array(await new Promise<ArrayBuffer>((resolve, reject) => fs.readFile({
      filePath: path, position: 0, length: Math.min(bytes, 8), success: ({ data }) => {
        if (data instanceof ArrayBuffer) resolve(data);
        else reject(new Error('invalid photo header'));
      }, fail: reject,
    })));
    const startsWith = (signature: number[]) => signature.every((value, index) => header[index] === value);
    if (startsWith([255, 216, 255]) || startsWith([137, 80, 78, 71, 13, 10, 26, 10])) return path;
  } else if (bytes <= MAX_UPLOAD_BYTES) {
    const encoding = await uploadEncoding(fs, path);
    if (encoding) return encoding;
  }
  try {
    checkActive?.();
    return await compressPhoto(fs, path, getCanvas, checkActive, direct);
  } catch (error) {
    throw Object.assign(new Error('照片处理未完成，请重新提交。若仍失败，可换一张标签清晰的照片'), {
      photoCode: 'IMAGE_COMPRESS', errCode: (error as { errCode?: unknown })?.errCode,
    });
  }
}

module.exports = { preparePhoto };
