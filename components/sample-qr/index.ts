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
 * 可直接被 tests/sample-qr.test.js 覆盖。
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

const QRCode: VendorQrCodeConstructor = require('../../vendor/qrcode');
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
  status: 'empty' | 'ready' | 'failed';
  message: string;
  viewSize: number;
}

interface CanvasNode {
  width: number;
  height: number;
  getContext(contextType: '2d'): (QrDrawContext & { scale(x: number, y: number): void }) | null;
}

interface CanvasQuery {
  in(component: unknown): CanvasQuery;
  select(selector: string): CanvasQuery;
  fields(options: { node: boolean }): { exec(callback: (rows: Array<{ node?: CanvasNode }>) => void): void };
}

interface SampleQrInstance {
  data: SampleQrData;
  properties: { payload?: string; size?: number; errorCorrection?: string };
  renderToken: number;
  setData(values: Partial<SampleQrData>): void;
  createSelectorQuery(): CanvasQuery;
  scheduleRender(): void;
  draw(token: number): void;
  retry(): void;
}

// 仓库还没接 miniprogram-api-typings（随 CDPF-28 的类型检查一起接），这里只声明本文件用到的成员。
declare const Component: (options: Record<string, unknown>) => void;
declare const wx: { getSystemInfoSync(): { pixelRatio: number } };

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
    /** 组件边长（px），实际按整模块绘制。 */
    size: { type: Number, value: DEFAULT_SIZE },
    errorCorrection: { type: String, value: 'M' },
  },
  data: { status: 'empty', message: '', viewSize: DEFAULT_SIZE } as SampleQrData,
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
    attached(this: SampleQrInstance) {
      this.renderToken = 0;
      this.setData({ viewSize: normalizeSize(this.properties.size) });
      this.scheduleRender();
    },
  },
  methods: {
    retry(this: SampleQrInstance) {
      this.scheduleRender();
    },
    /** 每次请求拿一个令牌，迟到的回包和重试前的绘制结果都丢弃。 */
    scheduleRender(this: SampleQrInstance) {
      this.renderToken = (this.renderToken || 0) + 1;
      this.draw(this.renderToken);
    },
    draw(this: SampleQrInstance, token: number) {
      const result = encodeSampleQr(this.properties.payload, this.properties.errorCorrection as QrErrorCorrection);
      if (result.status !== 'ready') {
        this.setData({ status: result.status, message: result.message });
        return;
      }

      const size = normalizeSize(this.properties.size);
      const select = (): CanvasQuery => this.createSelectorQuery();
      let query: CanvasQuery;
      try {
        query = select().in(this).select('#qr-canvas');
      } catch (error) {
        this.setData({ status: 'failed', message: '二维码画布未就绪，请重试' });
        return;
      }
      query.fields({ node: true }).exec((rows) => {
        if (token !== this.renderToken) return;
        const node = rows && rows[0] ? rows[0].node : undefined;
        if (!node) {
          this.setData({ status: 'failed', message: '二维码画布未就绪，请重试' });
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
          return;
        }
        this.setData({ status: 'ready', message: '' });
      });
    },
  },
};

Component(componentOptions);

module.exports = {
  QUIET_ZONE,
  DEFAULT_SIZE,
  encodeSampleQr,
  renderQr,
  normalizeSize,
  componentOptions,
};
