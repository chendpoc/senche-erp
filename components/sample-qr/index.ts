/**
 * 样品二维码展示组件（canvas 2d）与它的编码/绘制适配函数。
 *
 * 输入是服务端下发的不透明 payload：本文件不解析前缀、编号或业务含义，只判断
 * 空值和容量。空 payload 显示空码状态，编码或绘制失败显示可重试的失败状态。
 * 编码算法复用仓库已有的 `vendor/qrcode`（Kazuhiko Arase 的 qrcode-generator，
 * 已改成 CommonJS），这里不实现二维码编码。
 *
 * 适配函数和组件同文件，是因为仓库还没有小程序侧的 TypeScript 编译与模块解析
 * 约定（见 docs/sample-qr.md「缺口」）；跨文件 `.ts` require 在开发者工具和
 * Node 里解析规则不同，先不引入这层不确定性。适配函数由 module.exports 暴露，
 * 可直接被 tests/sample-qr.test.ts 覆盖。
 *
 * 两个 vendor require 都必须写文件级路径：Node 支持目录 require（走 index.js），
 * 微信开发者工具不支持，写 `../../vendor/qrcode` 会在模拟器里直接报
 * `module 'vendor/qrcode.js' is not defined`。
 */

interface VendorQrCode {
  typeNumber: number;
  addData(data: string): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, col: number): boolean;
}

interface VendorQrCodeConstructor {
  new (typeNumber: number, errorCorrectLevel: number): VendorQrCode;
}

const QRCode: VendorQrCodeConstructor = require('../../vendor/qrcode/index');
const errorCorrectLevels: Record<string, number> = require('../../vendor/qrcode/QRErrorCorrectLevel');

type QrErrorCorrection = 'L' | 'M' | 'Q' | 'H';

interface QrMatrix {
  status: 'ready';
  version: number;
  moduleCount: number;
  quietZone: number;
  modules: boolean[][];
}

type QrFailureReason = 'invalid_payload' | 'payload_too_long' | 'encode_failed';

interface QrFailure {
  status: 'empty' | 'failed';
  reason: QrFailureReason;
  message: string;
}

type QrResult = QrMatrix | QrFailure;

/** 绘制只需要 fillStyle 和 fillRect，canvas 2d 和测试替身都满足。 */
interface QrDrawContext {
  fillStyle: string;
  fillRect(x: number, y: number, width: number, height: number): void;
}

/** 清屏只需要 clearRect，canvas 2d 和测试替身都满足。 */
interface QrClearContext {
  clearRect(x: number, y: number, width: number, height: number): void;
}

/** 最近一次真正落笔的画布，用于之后进入空态/失败态时把上一张码抹掉。 */
interface PaintedCanvas {
  context: QrClearContext;
  width: number;
  height: number;
}

interface QrDrawOptions {
  size: number;
  dark?: string;
  light?: string;
  quietZone?: number;
}

type QrRenderResult =
  | { status: 'ready'; moduleSize: number; symbolSize: number }
  | { status: 'failed'; reason: 'size_too_small' | 'invalid_context'; message: string };

/** 二维码规范要求符号四周留 4 个模块的静区，扫码器依赖它定位。 */
const QUIET_ZONE = 4;
const DEFAULT_SIZE = 220;
const MIN_SIZE = 64;

const emptyResult = (): QrFailure => ({ status: 'empty', reason: 'invalid_payload', message: '' });

/**
 * 把不透明 payload 编码成二维码矩阵。payload 只做空值和类型判断，不改写内容。
 * 容量按二维码字节模式的实际上限判断，由编码库抛出溢出错误。
 */
function encodeSampleQr(payload: unknown, errorCorrection: QrErrorCorrection = 'M'): QrResult {
  if (payload === undefined || payload === null) return emptyResult();
  if (typeof payload !== 'string') {
    return { status: 'failed', reason: 'invalid_payload', message: '样品码数据格式不正确' };
  }
  if (payload.trim().length === 0) return emptyResult();

  const level = errorCorrectLevels[errorCorrection];
  const code = new QRCode(0, typeof level === 'number' ? level : errorCorrectLevels.M);
  try {
    code.addData(payload);
    code.make();
  } catch (error) {
    const overflow = error instanceof Error && /overflow/i.test(error.message);
    return overflow
      ? { status: 'failed', reason: 'payload_too_long', message: '样品码数据超出二维码容量' }
      : { status: 'failed', reason: 'encode_failed', message: '二维码生成失败' };
  }

  const moduleCount = code.getModuleCount();
  const modules: boolean[][] = [];
  for (let row = 0; row < moduleCount; row += 1) {
    const line: boolean[] = [];
    for (let col = 0; col < moduleCount; col += 1) line.push(code.isDark(row, col));
    modules.push(line);
  }
  return { status: 'ready', version: code.typeNumber, moduleCount, quietZone: QUIET_ZONE, modules };
}

/**
 * 按整像素绘制二维码：每个模块取整数边长，符号在画布内居中，整块画布铺浅色底，
 * 避免亚像素缩放让扫码器误判模块边界。
 */
function renderQr(
  context: QrDrawContext | null | undefined,
  matrix: QrMatrix,
  options: QrDrawOptions,
): QrRenderResult {
  if (!context || typeof context.fillRect !== 'function') {
    return { status: 'failed', reason: 'invalid_context', message: '二维码画布不可用' };
  }
  const size = Math.floor(Number(options.size));
  const quietZone = Math.max(0, Math.floor(options.quietZone ?? matrix.quietZone));
  const total = matrix.moduleCount + quietZone * 2;
  const moduleSize = Number.isFinite(size) && size > 0 ? Math.floor(size / total) : 0;
  if (moduleSize < 1) {
    return { status: 'failed', reason: 'size_too_small', message: '画布尺寸不足以显示二维码' };
  }

  const symbolSize = moduleSize * total;
  const offset = Math.floor((size - symbolSize) / 2);
  context.fillStyle = options.light ?? '#FFFFFF';
  context.fillRect(0, 0, size, size);
  context.fillStyle = options.dark ?? '#000000';
  for (let row = 0; row < matrix.moduleCount; row += 1) {
    for (let col = 0; col < matrix.moduleCount; col += 1) {
      if (!matrix.modules[row][col]) continue;
      context.fillRect(
        offset + (col + quietZone) * moduleSize,
        offset + (row + quietZone) * moduleSize,
        moduleSize,
        moduleSize,
      );
    }
  }
  return { status: 'ready', moduleSize, symbolSize };
}

/** 组件尺寸取整像素；非法值退回默认尺寸，过小由 renderQr 报失败。 */
function normalizeSize(value: unknown): number {
  const size = Math.floor(Number(value));
  return Number.isFinite(size) && size >= MIN_SIZE ? size : DEFAULT_SIZE;
}

interface SampleQrData {
  status: 'empty' | 'rendering' | 'ready' | 'failed';
  previewPath: string;
  message: string;
  viewSize: number;
  exporting?: boolean;
}

interface CanvasNode {
  width: number;
  height: number;
  getContext(contextType: '2d'): (QrDrawContext & QrClearContext & { scale(x: number, y: number): void }) | null;
}

interface CanvasQuery {
  in(component: unknown): CanvasQuery;
  select(selector: string): CanvasQuery;
  fields(options: { node: boolean }): { exec(callback: (rows: Array<{ node?: CanvasNode }>) => void): void };
}

interface SampleQrInstance {
  data: SampleQrData;
  properties: { payload?: string; size?: number; errorCorrection?: string; labelTitle?: string; labelCode?: string; exportable?: boolean };
  renderToken: number;
  paintedCanvas: PaintedCanvas | null;
  setData(values: Partial<SampleQrData>): void;
  createSelectorQuery(): CanvasQuery;
  scheduleRender(): void;
  draw(token: number): void;
  clearCanvas(token: number): void;
  retry(): void;
}

// 仓库还没接 miniprogram-api-typings（随 CDPF-28 的类型检查一起接），这里只声明本文件用到的成员。
declare const Component: (options: Record<string, unknown>) => void;
type FileResult = { tempFilePath: string };
type FileCallbacks = { success: () => void; fail: (error: { errMsg?: string }) => void };
declare const wx: {
  getSystemInfoSync(): { pixelRatio: number };
  canvasToTempFilePath(options: { canvas: CanvasNode; fileType: string; quality: number;
    success(result: FileResult): void; fail(error: unknown): void }, component: SampleQrInstance): void;
  saveImageToPhotosAlbum(options: FileCallbacks & { filePath: string }): void;
  openDocument(options: FileCallbacks & { filePath: string; fileType: string; showMenu: boolean }): void;
  getFileSystemManager(): {
    readFileSync(path: string): ArrayBuffer;
    writeFileSync(path: string, data: ArrayBuffer): void;
  };
  env: { USER_DATA_PATH: string };
  showToast(options: { title: string; icon: string }): void;
};
const LABEL_WIDTH = 600;
const LABEL_HEIGHT = 726;

// A single printable 60 × 72.6 mm label. The JPEG already contains the QR and the native
// canvas-rendered text, so every PDF viewer gets the same glyphs without an external font.
function labelPdf(jpeg: Uint8Array): ArrayBuffer {
  const chunks: Uint8Array[] = [];
  const offsets = [0];
  let bytes = 0;
  function append(value: string | Uint8Array) {
    const part = typeof value === 'string' ? Uint8Array.from(value, character => character.charCodeAt(0)) : value;
    chunks.push(part);
    bytes += part.length;
  }
  function object(number: number, body: string) {
    offsets[number] = bytes;
    append(number + ' 0 obj\n' + body + '\nendobj\n');
  }
  append('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  const width = (LABEL_WIDTH / 10 * 72 / 25.4).toFixed(3);
  const height = (LABEL_HEIGHT / 10 * 72 / 25.4).toFixed(3);
  object(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + width + ' ' + height +
    '] /Resources << /XObject << /Label 4 0 R >> >> /Contents 5 0 R >>');
  offsets[4] = bytes;
  append('4 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + LABEL_WIDTH + ' /Height ' + LABEL_HEIGHT +
    ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpeg.length + ' >>\nstream\n');
  append(jpeg);
  append('\nendstream\nendobj\n');
  const paint = 'q ' + width + ' 0 0 ' + height + ' 0 0 cm /Label Do Q\n';
  object(5, '<< /Length ' + paint.length + ' >>\nstream\n' + paint + 'endstream');
  const xref = bytes;
  append('xref\n0 6\n0000000000 65535 f \n');
  for (const offset of offsets.slice(1)) append(String(offset).padStart(10, '0') + ' 00000 n \n');
  append('trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
  const result = new Uint8Array(bytes);
  let cursor = 0;
  for (const chunk of chunks) { result.set(chunk, cursor); cursor += chunk.length; }
  return result.buffer;
}
interface LabelContext extends QrDrawContext {
  save(): void; restore(): void; translate(x: number, y: number): void;
  textAlign: string; font: string; fillText(text: string, x: number, y: number, width: number): void;
}
async function drawLabel(instance: SampleQrInstance, payload: string, title: string, code: string, fileType: string) {
  const node = await new Promise<CanvasNode>((resolve, reject) => {
    instance.createSelectorQuery().in(instance).select('#label-canvas').fields({ node: true })
      .exec(rows => rows[0]?.node ? resolve(rows[0].node) : reject(new Error('标签画布未就绪')));
  });
  const matrix = encodeSampleQr(payload, instance.properties.errorCorrection as QrErrorCorrection);
  if (matrix.status !== 'ready') throw new Error('标签二维码不可用');
  node.width = LABEL_WIDTH;
  node.height = LABEL_HEIGHT;
  const ctx = node.getContext('2d') as unknown as LabelContext;
  if (!ctx) throw new Error('标签画布不可用');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, LABEL_WIDTH, LABEL_HEIGHT);
  ctx.save(); ctx.translate(16, 16);
  const result = renderQr(ctx, matrix, { size: LABEL_WIDTH - 32 });
  ctx.restore();
  if (result.status !== 'ready') throw new Error('标签绘制失败');
  ctx.fillStyle = '#111111'; ctx.textAlign = 'center';
  ctx.font = 'bold 32px sans-serif'; ctx.fillText(title, LABEL_WIDTH / 2, 628, LABEL_WIDTH - 48);
  ctx.font = '24px sans-serif'; ctx.fillText(code, LABEL_WIDTH / 2, 680, LABEL_WIDTH - 48);
  return new Promise<string>((resolve, reject) => wx.canvasToTempFilePath({
    canvas: node, fileType, quality: 1, success: result => resolve(result.tempFilePath), fail: reject,
  }, instance));
}

function readPixelRatio(): number {
  try {
    const ratio = Number(wx.getSystemInfoSync().pixelRatio);
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  } catch (error) {
    return 1;
  }
}

const componentOptions = {
  properties: {
    /** 服务端下发的不透明 payload；空值表示尚未发码。 */
    payload: { type: String, value: '' },
    labelTitle: { type: String, value: '' },
    labelCode: { type: String, value: '' },
    exportable: { type: Boolean, value: false },
    /** 组件边长（px），实际按整模块绘制。 */
    size: { type: Number, value: DEFAULT_SIZE },
    errorCorrection: { type: String, value: 'M' },
  },
  data: { status: 'empty', message: '', previewPath: '', viewSize: DEFAULT_SIZE } as SampleQrData,
  observers: {
    'payload, errorCorrection'(this: SampleQrInstance) {
      this.scheduleRender();
    },
    'size'(this: SampleQrInstance) {
      this.setData({ viewSize: normalizeSize(this.properties.size) });
      this.scheduleRender();
    },
  },
  lifetimes: {
    detached(this: SampleQrInstance) { this.renderToken += 1; },
    attached(this: SampleQrInstance) {
      this.renderToken = this.renderToken || 0;
      this.paintedCanvas = null;
      this.setData({ viewSize: normalizeSize(this.properties.size) });
      this.scheduleRender();
    },
  },
  methods: {
    async exportLabel(this: SampleQrInstance, event: { currentTarget: { dataset: { format: string } } }) {
      const { payload, labelTitle = '', labelCode = '', exportable } = this.properties;
      if (!exportable || !payload || this.data.status !== 'ready' || this.data.exporting) return;
      const token = this.renderToken;
      const active = () => this.properties.exportable && token === this.renderToken && payload === this.properties.payload &&
        labelTitle === this.properties.labelTitle && labelCode === this.properties.labelCode;
      const print = event.currentTarget.dataset.format === 'pdf';
      this.setData({ exporting: true });
      try {
        const file = await drawLabel(this, payload, labelTitle, labelCode, print ? 'jpg' : 'png');
        if (!active()) return;
        if (print) {
          const fs = wx.getFileSystemManager();
          const pdf = wx.env.USER_DATA_PATH + '/仓储打印标签.pdf';
          fs.writeFileSync(pdf, labelPdf(new Uint8Array(fs.readFileSync(file))));
          await new Promise<void>((resolve, reject) => wx.openDocument({
            filePath: pdf, fileType: 'pdf', showMenu: true, success: resolve, fail: reject,
          }));
        } else {
          await new Promise<void>((resolve, reject) => wx.saveImageToPhotosAlbum({
            filePath: file, success: resolve, fail: reject,
          }));
          if (active()) wx.showToast({ title: '标签已保存到相册', icon: 'success' });
        }
      } catch (error) {
        if (active() && !/cancel/i.test(error?.errMsg || '')) {
          wx.showToast({ title: print ? '打印文件打开失败，请重试' : '保存失败，请检查相册权限', icon: 'none' });
        }
      } finally { this.setData({ exporting: false }); }
    },
    retry(this: SampleQrInstance) {
      this.scheduleRender();
    },
    /** 每次请求拿一个令牌，迟到的回包和重试前的绘制结果都丢弃。 */
    scheduleRender(this: SampleQrInstance) {
      this.renderToken = (this.renderToken || 0) + 1;
      this.setData({ status: 'rendering', previewPath: '', message: '' });
      this.draw(this.renderToken);
    },
    /**
     * 进入非就绪态时把上一张码从画布上抹掉。
     *
     * 只靠 `.is-pending { opacity: 0 }` 不够：微信开发者工具 36.6.0（基础库 3.18.0）
     * 里已绘制的 canvas 内容仍压在状态面板上层，opacity 和白底面板都盖不住，先出码
     * 再转空态时上一张码会留在画面上（见 docs/sample-qr.md）。所以显式清屏。
     *
     * 用的不是一次新的 selector 查询，而是最近一次真正落笔的 2d 上下文：它随画布
     * 存活，不受布局时序影响。按位图尺寸清，是因为绘制时按 pixelRatio 缩放过——用户
     * 坐标下清位图大小至少覆盖整块画布，多清的部分落在画布外，无副作用。
     * 没画过就跳过：冷启动的空态本来就没有旧码。
     */
    clearCanvas(this: SampleQrInstance, token: number) {
      if (token !== this.renderToken) return;
      const painted = this.paintedCanvas;
      this.paintedCanvas = null;
      if (!painted) return;
      try {
        painted.context.clearRect(0, 0, painted.width, painted.height);
      } catch (error) {
        // 画布已销毁等情况下清不掉也不改状态：此时也没有可见的旧码。
      }
    },
    draw(this: SampleQrInstance, token: number) {
      if (token !== this.renderToken) return;
      const result = encodeSampleQr(this.properties.payload, this.properties.errorCorrection as QrErrorCorrection);
      if (result.status !== 'ready') {
        this.setData({ status: result.status, message: result.message });
        this.clearCanvas(token);
        return;
      }

      const size = normalizeSize(this.properties.size);
      const select = (): CanvasQuery => this.createSelectorQuery();
      let query: CanvasQuery;
      try {
        query = select().in(this).select('#qr-canvas');
      } catch (error) {
        this.setData({ status: 'failed', message: '二维码画布未就绪，请重试' });
        this.clearCanvas(token);
        return;
      }
      query.fields({ node: true }).exec((rows) => {
        if (token !== this.renderToken) return;
        const node = rows && rows[0] ? rows[0].node : undefined;
        if (!node) {
          this.setData({ status: 'failed', message: '二维码画布未就绪，请重试' });
          this.clearCanvas(token);
          return;
        }
        const pixelRatio = readPixelRatio();
        node.width = Math.round(size * pixelRatio);
        node.height = Math.round(size * pixelRatio);
        const context = node.getContext('2d');
        if (context && typeof context.scale === 'function') context.scale(pixelRatio, pixelRatio);
        const render = renderQr(context, result, { size });
        if (render.status !== 'ready') {
          this.setData({ status: 'failed', message: render.message });
          this.clearCanvas(token);
          return;
        }
        this.paintedCanvas = context ? { context, width: node.width, height: node.height } : null;
        // A native canvas can remain blank behind an animated popup after the draw completes.
        // Publish a raster in the same image layer as the dialog and discard superseded exports.
        const failed = () => {
          if (token !== this.renderToken) return;
          this.setData({ status: 'failed', previewPath: '', message: '码图生成失败，请重试' });
          this.clearCanvas(token);
        };
        try {
          wx.canvasToTempFilePath({
            canvas: node, fileType: 'png', quality: 1,
            success: ({ tempFilePath }) => {
              if (token !== this.renderToken) return;
              if (!tempFilePath) { failed(); return; }
              this.setData({ status: 'ready', previewPath: tempFilePath, message: '' });
            },
            fail: failed,
          }, this);
        } catch { failed(); }
      });
    },
  },
};

Component(componentOptions);

module.exports = {
  labelPdf,
  QUIET_ZONE,
  DEFAULT_SIZE,
  encodeSampleQr,
  renderQr,
  normalizeSize,
  componentOptions,
};
