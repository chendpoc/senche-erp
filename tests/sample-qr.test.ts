/**
 * 样品二维码组件的业务回归：适配函数、整模块绘制和组件生命周期。
 *
 * 用例直接加载 `components/sample-qr/index.ts`，所以运行环境要具备 Node 的类型剥离
 * 能力（Node 24，或 22.18 以上）。不支持的 Node 会在加载本文件时明确报错，不会
 * 静默跳过。解码用例依赖 `tools/` 里的 jsQR，未安装时带原因跳过。
 */
type ErrorCorrectionLevel = 'L' | 'M' | 'Q' | 'H';

interface QrReady {
  status: 'ready';
  version: number;
  moduleCount: number;
  quietZone: number;
  modules: boolean[][];
}

interface QrEmpty {
  status: 'empty';
  reason: string;
  message: string;
}

interface QrFailed {
  status: 'failed';
  reason: string;
  message: string;
}

type QrResult = QrReady | QrEmpty | QrFailed;

interface QrFillOperation {
  style: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 绘制只需要 fillStyle 和 fillRect，与组件里的消费者一致。 */
interface QrDrawContext {
  fillStyle: string;
  fillRect(x: number, y: number, width: number, height: number): void;
}

/** 清屏只需要 clearRect，与组件里的消费者一致。 */
interface QrClearContext {
  clearRect(x: number, y: number, width: number, height: number): void;
}

interface QrClearOperation {
  x: number;
  y: number;
  width: number;
  height: number;
}

type QrRenderResult =
  | { status: 'ready'; moduleSize: number; symbolSize: number }
  | { status: 'failed'; reason: string; message: string };

interface SampleQrData {
  previewPath: string;
  status: 'empty' | 'ready' | 'failed';
  message: string;
  viewSize: number;
}

interface SampleQrProperties {
  payload?: unknown;
  size?: unknown;
  errorCorrection?: unknown;
}

interface CanvasNode {
  width: number;
  height: number;
  available: boolean;
  scales: number[][];
  operations: QrFillOperation[];
  clearOperations: QrClearOperation[];
  getContext(type: '2d'): (QrDrawContext & QrClearContext & { scale(x: number, y: number): void }) | null;
}

interface CanvasQuery {
  in(component: unknown): CanvasQuery;
  select(selector: string): CanvasQuery;
  fields(options: { node: boolean }): { exec(callback: (rows: Array<{ node?: CanvasNode }>) => void): void };
}

interface SampleQrInstance {
  data: SampleQrData;
  properties: SampleQrProperties;
  renderToken: number;
  paintedCanvas: { context: QrClearContext; width: number; height: number } | null;
  setData(values: Partial<SampleQrData>): void;
  createSelectorQuery(): CanvasQuery;
  scheduleRender(): void;
  draw(token: number): void;
  clearCanvas(token: number): void;
  retry(): void;
}

interface ComponentOptions {
  properties: {
    payload: { type: StringConstructor; value: string };
    size: { type: NumberConstructor; value: number };
    errorCorrection: { type: StringConstructor; value: string };
  };
  data: SampleQrData;
  observers: Record<string, (this: SampleQrInstance) => void>;
  lifetimes: { attached(this: SampleQrInstance): void };
  methods: {
    retry(this: SampleQrInstance): void;
    scheduleRender(this: SampleQrInstance): void;
    draw(this: SampleQrInstance, token: number): void;
    clearCanvas(this: SampleQrInstance, token: number): void;
  };
}

interface SampleQrModule {
  QUIET_ZONE: number;
  DEFAULT_SIZE: number;
  encodeSampleQr(payload: unknown, errorCorrection?: ErrorCorrectionLevel): QrResult;
  renderQr(context: QrDrawContext | null | undefined, matrix: QrReady, options: { size: number }): QrRenderResult;
  normalizeSize(value: unknown): number;
  componentOptions: ComponentOptions;
}
interface TestRunner {
  (name: string, fn: () => void): void;
  (name: string, options: { skip?: boolean | string }, fn: () => void): void;
}

interface QrDecoderResult {
  data: string;
}

type QrDecoder = (pixels: Uint8ClampedArray, width: number, height: number) => QrDecoderResult | null;

// 仓库还没有小程序侧的 miniprogram-api-typings，这里只声明组件用到的全局成员。
interface RasterCallbacks { success(result: { tempFilePath: string }): void; fail(error: unknown): void }
interface WechatGlobals {
  Component?: (options: ComponentOptions) => void;
  wx?: { getSystemInfoSync(): { pixelRatio: number }; canvasToTempFilePath(options: RasterCallbacks): void };
}

const test: TestRunner = require('node:test');
const assert: {
  equal(actual: unknown, expected: unknown, message?: string): void;
  ok(value: unknown, message?: string): void;
  match(actual: string, expected: RegExp): void;
  deepEqual(actual: unknown, expected: unknown, message?: string): void;
  notDeepEqual(actual: unknown, expected: unknown): void;
} = require('node:assert/strict');
const { createRequire }: { createRequire(id: string): (id: string) => unknown } = require('node:module');
const fs: {
  readFileSync(path: string, encoding: 'utf8'): string;
  statSync(path: string): { isFile(): boolean };
} = require('node:fs');
const pathModule: {
  dirname(path: string): string;
  resolve(...parts: string[]): string;
} = require('node:path');

const wechat = globalThis as unknown as WechatGlobals;
let registered: ComponentOptions | null = null;
wechat.Component = (options: ComponentOptions) => {
  registered = options;
};
wechat.wx = { getSystemInfoSync: () => ({ pixelRatio: 2 }), canvasToTempFilePath: options => options.success({ tempFilePath: 'test-code.png' }) };
const qr: SampleQrModule = require('../apps/miniprogram/components/sample-qr/index.ts');

// 解码验证依赖 tools 里的 jsQR；没有安装就跳过，不静默通过。
const toolsRequire = createRequire(require.resolve('../tools/package.json'));
let jsQR: QrDecoder | null = null;
try {
  jsQR = toolsRequire('jsqr') as QrDecoder;
} catch {
  jsQR = null;
}
const decodeReason = '安装 tools 依赖后执行：npm --prefix tools ci';

type Ready<T> = Extract<T, { status: 'ready' }>;
type Failed<T> = Extract<T, { status: 'failed' }>;

/** 断言就绪并收窄类型，失败信息直接说明实际状态。 */
function ready<T extends { status: string }>(result: T): Ready<T> {
  if (result.status !== 'ready') throw new Error(`预期就绪，实际为 ${result.status}`);
  return result as Ready<T>;
}

/** 断言失败并收窄类型，失败信息直接说明实际状态。 */
function failed<T extends { status: string }>(result: T): Failed<T> {
  if (result.status !== 'failed') throw new Error(`预期失败，实际为 ${result.status}`);
  return result as Failed<T>;
}

const it = (name: string, fn: () => void): void => {
  test(name, fn);
};

const decodes = (name: string, fn: () => void): void => {
  if (jsQR) {
    test(name, fn);
    return;
  }
  test(name, { skip: decodeReason }, fn);
};

/** 文件存在且是普通文件；不存在或是个目录都返回 false。 */
function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch (error) {
    return false;
  }
}

const DARK = '#000000';
const LIGHT = '#FFFFFF';
const payload = (seed: string): string => `SENCHE:SQ1:${seed.repeat(32 / seed.length)}`;
const firstPayload = payload('0123456789abcdef');
const secondPayload = payload('fedcba9876543210');

function capture(): { context: QrDrawContext; operations: QrFillOperation[] } {
  const operations: QrFillOperation[] = [];
  const context: QrDrawContext = {
    fillStyle: '',
    fillRect(x: number, y: number, width: number, height: number) {
      operations.push({ style: this.fillStyle, x, y, width, height });
    },
  };
  return { context, operations };
}

function rasterize(operations: QrFillOperation[], size: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  for (const operation of operations) {
    if (operation.style !== DARK) continue;
    for (let y = operation.y; y < operation.y + operation.height; y += 1) {
      for (let x = operation.x; x < operation.x + operation.width; x += 1) {
        const offset = (y * size + x) * 4;
        pixels[offset] = 0;
        pixels[offset + 1] = 0;
        pixels[offset + 2] = 0;
      }
    }
  }
  return pixels;
}

function darkness(matrix: QrReady): number {
  let dark = 0;
  for (const row of matrix.modules) for (const module of row) if (module) dark += 1;
  return dark;
}

function canvasNode(): CanvasNode {
  const node: CanvasNode = {
    width: 0,
    height: 0,
    available: true,
    scales: [],
    operations: [],
    clearOperations: [],
    getContext(type: '2d') {
      assert.equal(type, '2d');
      if (!node.available) return null;
      return {
        fillStyle: '',
        fillRect(x: number, y: number, width: number, height: number) {
          node.operations.push({ style: this.fillStyle, x, y, width, height });
        },
        clearRect(x: number, y: number, width: number, height: number) {
          node.clearOperations.push({ x, y, width, height });
        },
        scale(x: number, y: number) {
          node.scales.push([x, y]);
        },
      };
    },
  };
  return node;
}

interface RenderState {
  node: CanvasNode | null;
  queryThrows: boolean;
  deferCallback: boolean;
  callback: ((rows: Array<{ node?: CanvasNode }>) => void) | null;
}

function instance(
  properties: SampleQrProperties,
  options: { node?: CanvasNode | null; queryThrows?: boolean; deferCallback?: boolean } = {},
): { inst: SampleQrInstance; state: RenderState } {
  const definition = qr.componentOptions;
  const state: RenderState = {
    node: options.node === undefined ? canvasNode() : options.node,
    queryThrows: Boolean(options.queryThrows),
    deferCallback: Boolean(options.deferCallback),
    callback: null,
  };
  const inst: SampleQrInstance = Object.assign(
    {
      data: structuredClone(definition.data),
      properties: Object.assign({ payload: '', size: 220, errorCorrection: 'M' }, properties),
      renderToken: 0,
      paintedCanvas: null,
      setData(this: SampleQrInstance, values: Partial<SampleQrData>) {
        Object.assign(this.data, values);
      },
      createSelectorQuery(): CanvasQuery {
        if (state.queryThrows) throw new Error('component not ready');
        const query: CanvasQuery = {
          in() {
            return query;
          },
          select(selector: string) {
            assert.equal(selector, '#qr-canvas');
            return query;
          },
          fields(fields: { node: boolean }) {
            assert.equal(fields.node, true);
            return {
              exec(callback: (rows: Array<{ node?: CanvasNode }>) => void) {
                state.callback = callback;
                if (state.deferCallback) return;
                callback(state.node ? [{ node: state.node }] : []);
              },
            };
          },
        };
        return query;
      },
    },
    definition.methods,
  );
  definition.lifetimes.attached.call(inst);
  return { inst, state };
}

it('空 payload 进入空码状态，不查询画布', () => {
  for (const empty of ['', '   ', undefined, null]) {
    const { inst } = instance({ payload: empty });
    assert.equal(inst.data.status, 'empty');
    assert.equal(inst.data.message, '');
  }
});

it('非字符串 payload 报格式错误而不是崩溃', () => {
  for (const invalid of [42, {}, [], true]) {
    const result = failed(qr.encodeSampleQr(invalid));
    assert.equal(result.reason, 'invalid_payload');
    assert.equal(result.message, '样品码数据格式不正确');
  }
});

it('超容量 payload 报容量错误', () => {
  const result = failed(qr.encodeSampleQr('x'.repeat(4000)));
  assert.equal(result.reason, 'payload_too_long');
  assert.equal(result.message, '样品码数据超出二维码容量');
});

it('同一 payload 编码稳定，不同 payload 编码不同', () => {
  const first = ready(qr.encodeSampleQr(firstPayload));
  const again = ready(qr.encodeSampleQr(firstPayload));
  const other = ready(qr.encodeSampleQr(secondPayload));
  assert.deepEqual(first.modules, again.modules);
  assert.notDeepEqual(first.modules, other.modules);
});

it('矩阵是可识别的二维码符号：定位图案、静区和版本尺寸', () => {
  const matrix = ready(qr.encodeSampleQr(firstPayload));
  assert.equal(matrix.moduleCount, matrix.version * 4 + 17);
  assert.equal(matrix.quietZone, 4);
  assert.equal(matrix.quietZone, qr.QUIET_ZONE);
  const finder = [{ row: 0, col: 0 }, { row: 0, col: matrix.moduleCount - 7 }, { row: matrix.moduleCount - 7, col: 0 }];
  for (const { row, col } of finder) {
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 7; c += 1) {
        const border = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        assert.equal(matrix.modules[row + r][col + c], border || core, `定位图案 ${row},${col} 的第 ${r},${c} 个模块`);
      }
    }
  }
});

it('绘制按整模块铺满画布，深色模块数与矩阵一致', () => {
  const matrix = ready(qr.encodeSampleQr(firstPayload));
  const size = 417;
  const { context, operations } = capture();
  const render = ready(qr.renderQr(context, matrix, { size }));
  assert.equal(render.moduleSize, Math.floor(size / (matrix.moduleCount + 8)));
  assert.equal(operations.length, darkness(matrix) + 1);
  assert.deepEqual(operations[0], { style: LIGHT, x: 0, y: 0, width: size, height: size });
  const offset = Math.floor((size - render.symbolSize) / 2);
  for (const operation of operations.slice(1)) {
    assert.equal(operation.style, DARK);
    assert.equal(operation.width, render.moduleSize);
    assert.equal((operation.x - offset) % render.moduleSize, 0);
    assert.equal((operation.y - offset) % render.moduleSize, 0);
    assert.ok(operation.x >= 0 && operation.x + operation.width <= size);
    assert.ok(operation.y >= 0 && operation.y + operation.height <= size);
  }
  assert.equal(offset, Math.floor((size - render.moduleSize * (matrix.moduleCount + 8)) / 2));
});

it('画布不可用或尺寸过小时明确失败', () => {
  const matrix = ready(qr.encodeSampleQr(firstPayload));
  assert.deepEqual(qr.renderQr(null, matrix, { size: 220 }), {
    status: 'failed', reason: 'invalid_context', message: '二维码画布不可用',
  });
  assert.deepEqual(qr.renderQr(capture().context, matrix, { size: 20 }), {
    status: 'failed', reason: 'size_too_small', message: '画布尺寸不足以显示二维码',
  });
  assert.equal(qr.normalizeSize('not a size'), qr.DEFAULT_SIZE);
  assert.equal(qr.normalizeSize(12), qr.DEFAULT_SIZE);
  assert.equal(qr.normalizeSize(300.7), 300);
});

decodes('合成 payload 绘制后可被参考解码器还原', () => {
  const matrix = ready(qr.encodeSampleQr(firstPayload));
  const size = 410;
  const { context, operations } = capture();
  ready(qr.renderQr(context, matrix, { size }));
  const decoded = jsQR ? jsQR(rasterize(operations, size), size, size) : null;
  assert.ok(decoded, '解码器没有找到二维码');
  assert.equal(decoded ? decoded.data : '', firstPayload);
});

decodes('居中留边绘制不改变扫码结果', () => {
  const matrix = ready(qr.encodeSampleQr(secondPayload));
  const size = 417;
  const { context, operations } = capture();
  ready(qr.renderQr(context, matrix, { size }));
  const decoded = jsQR ? jsQR(rasterize(operations, size), size, size) : null;
  assert.ok(decoded, '解码器没有找到二维码');
  assert.equal(decoded ? decoded.data : '', secondPayload);
});

it('组件收到 payload 后按设备像素比绘制并进入就绪状态', () => {
  const node = canvasNode();
  const { inst } = instance({ payload: firstPayload, size: 240 }, { node });
  assert.equal(inst.data.status, 'ready');
  assert.equal(inst.data.message, '');
  assert.equal(inst.data.viewSize, 240);
  assert.equal(node.width, 480);
  assert.equal(node.height, 480);
  assert.deepEqual(node.scales, [[2, 2]]);
  assert.equal(node.operations.length, darkness(ready(qr.encodeSampleQr(firstPayload))) + 1);
});

it('画布未就绪、查询抛错、绘制失败都进入可重试的失败状态', () => {
  const missing = instance({ payload: firstPayload }, { node: null });
  assert.equal(missing.inst.data.status, 'failed');
  assert.match(missing.inst.data.message, /画布/);

  const thrown = instance({ payload: firstPayload }, { queryThrows: true });
  assert.equal(thrown.inst.data.status, 'failed');
  assert.match(thrown.inst.data.message, /画布/);

  const unavailable = canvasNode();
  unavailable.available = false;
  const broken = instance({ payload: firstPayload }, { node: unavailable });
  assert.equal(broken.inst.data.status, 'failed');
  assert.equal(broken.inst.data.message, '二维码画布不可用');

  const tooSmall = instance({ payload: 'x'.repeat(200), size: 64 }, { node: canvasNode() });
  assert.equal(tooSmall.inst.data.status, 'failed');
  assert.equal(tooSmall.inst.data.message, '画布尺寸不足以显示二维码');
});

it('重试会重新绘制并在成功后就绪', () => {
  const node = canvasNode();
  node.available = false;
  const { inst } = instance({ payload: firstPayload }, { node });
  assert.equal(inst.data.status, 'failed');
  node.available = true;
  inst.retry();
  assert.equal(inst.data.status, 'ready');
  assert.ok(node.operations.length > 0);
});

it('超容量 payload 显示失败，迟到的旧绘制结果被丢弃', () => {
  const node = canvasNode();
  const { inst, state } = instance({ payload: firstPayload }, { node });
  assert.equal(inst.data.status, 'ready');
  const staleCallback = state.callback;
  assert.ok(staleCallback, '渲染没有注册绘制回调');
  inst.properties.payload = 'x'.repeat(4000);
  inst.scheduleRender();
  assert.equal(inst.data.status, 'failed');
  assert.equal(inst.data.message, '样品码数据超出二维码容量');
  if (staleCallback) staleCallback([{ node }]);
  assert.equal(inst.data.status, 'failed');
});

it('先出码再转空态时把上一张码从画布上清掉', () => {
  const node = canvasNode();
  const { inst } = instance({ payload: firstPayload }, { node });
  assert.equal(inst.data.status, 'ready');
  const painted = node.operations.length;
  assert.ok(painted > 0, '首次绘制没有落笔');
  assert.equal(node.clearOperations.length, 0);

  inst.properties.payload = '';
  inst.scheduleRender();

  assert.equal(inst.data.status, 'empty');
  assert.equal(inst.data.message, '');
  // 清的是整块位图（220 px * pixelRatio 2），而不是重画一遍白底。
  assert.deepEqual(node.clearOperations, [{ x: 0, y: 0, width: 440, height: 440 }]);
  assert.equal(node.operations.length, painted);
});

it('先出码再转失败态时把上一张码从画布上清掉', () => {
  const overflow = canvasNode();
  const encoded = instance({ payload: firstPayload }, { node: overflow });
  assert.equal(encoded.inst.data.status, 'ready');
  encoded.inst.properties.payload = 'x'.repeat(4000);
  encoded.inst.scheduleRender();
  assert.equal(encoded.inst.data.status, 'failed');
  assert.equal(overflow.clearOperations.length, 1);

  // 绘制阶段才失败（画布拿不到上下文）也必须清掉上一张码。
  const broken = canvasNode();
  const painted = instance({ payload: firstPayload }, { node: broken });
  assert.equal(painted.inst.data.status, 'ready');
  broken.available = false;
  painted.inst.scheduleRender();
  assert.equal(painted.inst.data.status, 'failed');
  assert.equal(painted.inst.data.message, '二维码画布不可用');
  assert.equal(broken.clearOperations.length, 1);
});

it('空态和失败态恢复出码后重新画上二维码', () => {
  const node = canvasNode();
  const { inst } = instance({ payload: firstPayload }, { node });

  inst.properties.payload = '';
  inst.scheduleRender();
  assert.equal(inst.data.status, 'empty');
  assert.equal(node.clearOperations.length, 1);

  let before = node.operations.length;
  inst.properties.payload = secondPayload;
  inst.scheduleRender();
  assert.equal(inst.data.status, 'ready');
  assert.equal(inst.data.message, '');
  assert.equal(node.operations.length - before, darkness(ready(qr.encodeSampleQr(secondPayload))) + 1);

  inst.properties.payload = 'x'.repeat(4000);
  inst.scheduleRender();
  assert.equal(inst.data.status, 'failed');
  assert.equal(node.clearOperations.length, 2);

  before = node.operations.length;
  inst.properties.payload = firstPayload;
  inst.retry();
  assert.equal(inst.data.status, 'ready');
  assert.equal(node.operations.length - before, darkness(ready(qr.encodeSampleQr(firstPayload))) + 1);
});

it('迟到的绘制回调不会把旧码带回来', () => {
  const node = canvasNode();
  const { inst, state } = instance({ payload: firstPayload }, { node, deferCallback: true });
  const firstCallback = state.callback;
  assert.ok(firstCallback, '渲染没有注册绘制回调');

  // 回调还没回来就转空态：不应该清掉没画过的画布，也不应该有任何落笔。
  inst.properties.payload = '';
  inst.scheduleRender();
  assert.equal(inst.data.status, 'empty');
  if (firstCallback) firstCallback([{ node }]);
  assert.equal(inst.data.status, 'empty');
  assert.equal(node.operations.length, 0);
  assert.equal(node.clearOperations.length, 0);

  // 换成第二个 payload，回调正常回来之后进入就绪态。
  inst.properties.payload = secondPayload;
  inst.scheduleRender();
  const readyCallback = state.callback;
  assert.ok(readyCallback, '渲染没有注册绘制回调');
  if (readyCallback) readyCallback([{ node }]);
  assert.equal(inst.data.status, 'ready');
  const painted = node.operations.length;
  assert.ok(painted > 0, '就绪态没有落笔');

  // 清屏之后，更早的回包和重复回包都不能把旧码画回来。
  inst.properties.payload = '';
  inst.scheduleRender();
  assert.equal(inst.data.status, 'empty');
  assert.equal(node.clearOperations.length, 1);

  if (readyCallback) readyCallback([{ node }]);
  if (firstCallback) firstCallback([{ node }]);
  assert.equal(inst.data.status, 'empty');
  assert.equal(node.operations.length, painted);
  assert.equal(node.clearOperations.length, 1);
});

it('组件只用文件级 require 引 vendored 编码器', () => {
  const componentFile = require.resolve('../apps/miniprogram/components/sample-qr/index.ts');
  const source: string = fs.readFileSync(componentFile, 'utf8');
  const requests: string[] = [];
  const pattern = /require\('([^']*vendor\/qrcode[^']*)'\)/g;
  let match = pattern.exec(source);
  while (match) {
    requests.push(match[1]);
    match = pattern.exec(source);
  }
  assert.deepEqual(requests, ['../../vendor/qrcode/index', '../../vendor/qrcode/QRErrorCorrectLevel']);
  for (const request of requests) {
    // Node 支持目录 require（自动走 index.js），开发者工具不支持；写目录会在模拟器
    // 里报 `module 'vendor/qrcode.js' is not defined`，所以必须指向文件。
    const target = pathModule.resolve(pathModule.dirname(componentFile), request);
    const resolved = [target, `${target}.js`, `${target}.ts`].find(isFile);
    assert.ok(resolved, `${request} 解析不到文件（目录 require 在开发者工具里不成立）`);
  }
});

it('组件注册的就是导出的同一份定义', () => {
  assert.ok(registered, '组件没有调用 Component 注册');
  assert.equal(registered, qr.componentOptions);
  assert.equal(registered.properties.payload.type, String);
  assert.equal(registered.properties.size.value, qr.DEFAULT_SIZE);
});


it('only exposes a raster from the current QR generation', () => {
  const runtime = wechat.wx!;
  const original = runtime.canvasToTempFilePath;
  const queue: RasterCallbacks[] = [];
  runtime.canvasToTempFilePath = options => queue.push(options);
  try {
    const { inst } = instance({ payload: 'first' });
    inst.properties.payload = 'next';
    inst.scheduleRender();
    queue[0].success({ tempFilePath: 'stale.png' });
    assert.equal(inst.data.previewPath, '');
    queue[1].success({ tempFilePath: 'next.png' });
    assert.equal(inst.data.previewPath, 'next.png');
    inst.scheduleRender();
    assert.equal(inst.data.previewPath, '');
    queue[2].fail(new Error('failed'));
    assert.equal(inst.data.status, 'failed');
  } finally { runtime.canvasToTempFilePath = original; }
});
