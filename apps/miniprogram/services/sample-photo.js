const MAX_ALBUM_BYTES = 5_000_000;
// The warehouse uploadImage handler accepts at most 512 KiB of decoded JPG or PNG.
const MAX_UPLOAD_BYTES = 512 * 1024;
const JPEG_PRESETS = [[2400, 0.88], [2400, 0.76], [2000, 0.78], [1600, 0.78], [1280, 0.76], [1280, 0.64]];

async function fileSize(fs, path) {
  const size = await new Promise((resolve, reject) => fs.stat({
    path, success: ({ stats }) => resolve(stats?.size), fail: reject,
  }));
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('invalid photo size');
  return size;
}

async function uploadEncoding(fs, path) {
  const encoding = await new Promise((resolve, reject) => fs.readFile({
    filePath: path, encoding: 'base64', success: ({ data }) => resolve(data), fail: reject,
  }));
  if (typeof encoding !== 'string' || !encoding) throw new Error('empty image');
  const padding = encoding.endsWith('==') ? 2 : Number(encoding.endsWith('='));
  const bytes = Math.floor(encoding.length * 3 / 4) - padding;
  // Check the file signature. A temp path may have no reliable extension.
  return bytes <= MAX_UPLOAD_BYTES && /^(?:\/9j\/|iVBORw0KGg[opqr])/.test(encoding) ? encoding : '';
}

function loadImage(canvas, path) {
  return new Promise((resolve, reject) => {
    const image = canvas.createImage();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = path;
  });
}

function exportJpeg(canvas, width, height, quality) {
  return new Promise((resolve, reject) => wx.canvasToTempFilePath({
    canvas, x: 0, y: 0, width, height, destWidth: width, destHeight: height, fileType: 'jpg', quality,
    success: ({ tempFilePath }) => resolve(tempFilePath), fail: reject,
  }));
}

async function compressPhoto(fs, path, getCanvas, checkActive, direct) {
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

async function preparePhoto(path, getCanvas, checkActive, direct) {
  const fs = wx.getFileSystemManager();
  const bytes = await fileSize(fs, path);
  if (bytes > MAX_ALBUM_BYTES) {
    throw Object.assign(new Error('照片超过 5 MB，请移除后选择 5 MB 以内的照片'), { photoCode: 'IMAGE_SIZE' });
  }
  checkActive?.();
  if (direct) {
    const header = new Uint8Array(await new Promise((resolve, reject) => fs.readFile({
      filePath: path, position: 0, length: Math.min(bytes, 8), success: ({ data }) => resolve(data), fail: reject,
    })));
    const startsWith = (signature) => signature.every((value, index) => header[index] === value);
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
      photoCode: 'IMAGE_COMPRESS', errCode: error?.errCode,
    });
  }
}

module.exports = { preparePhoto };
