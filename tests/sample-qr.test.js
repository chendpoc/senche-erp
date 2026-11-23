const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');

// 组件源码是 TypeScript：Node 24 用类型剥离直接加载，更早的 Node 跳过并说明原因。
const typescript = Boolean(process.features.typescript);
const typescriptReason = '需要 Node 的类型剥离能力（Node 24，或 22.18 以上）加载 .ts 源码';

let registered = null;
globalThis.Component = (options) => { registered = options; };
globalThis.wx = { getSystemInfoSync: () => ({ pixelRatio: 2 }) };
const qr = typescript ? require('../components/sample-qr/index.ts') : null;

// 解码验证依赖 tools 里的 jsQR；没有安装就跳过，不静默通过。
const toolsRequire = createRequire(require.resolve('../tools/package.json'));
let jsQR = null;
try {
  jsQR = toolsRequire('jsqr');
} catch (error) {
  jsQR = null;
}
const decodeReason = '安装 tools 依赖后执行：npm --prefix tools ci';

const it = (name, fn) => test(name, { skip: typescript ? false : typescriptReason }, fn);
const decodes = (name, fn) => test(name, {
  skip: typescript && jsQR ? false : (typescript ? decodeReason : typescriptReason),
}, fn);

const DARK = '#000000';
const LIGHT = '#FFFFFF';
const payload = (seed) => `SENCHE:SQ1:${seed.repeat(32 / seed.length)}`;
const firstPayload = payload('0123456789abcdef');
const secondPayload = payload('fedcba9876543210');

function capture() {
  const operations = [];
  const context = {
    fillStyle: '',
    fillRect(x, y, width, height) {
      operations.push({ style: this.fillStyle, x, y, width, height });
    },
  };
  return { context, operations };
}

function rasterize(operations, size) {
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

function darkness(matrix) {
  let dark = 0;
  for (const row of matrix.modules) for (const module of row) if (module) dark += 1;
  return dark;
}

function canvasNode() {
  const node = { width: 0, height: 0, scales: [], operations: [], available: true };
  node.getContext = (type) => {
    assert.equal(type, '2d');
    if (!node.available) return null;
    return {
      fillStyle: '',
      fillRect(x, y, width, height) {
        node.operations.push({ style: this.fillStyle, x, y, width, height });
      },
      scale(x, y) { node.scales.push([x, y]); },
    };
  };
  return node;
}

function instance(properties, options = {}) {
  const definition = qr.componentOptions;
  const state = { node: options.node === undefined ? canvasNode() : options.node, queryThrows: Boolean(options.queryThrows) };
  const inst = {
    data: structuredClone(definition.data),
    properties: Object.assign({ payload: '', size: 220, errorCorrection: 'M' }, properties),
    renderToken: 0,
    setData(values) { Object.assign(this.data, values); },
    createSelectorQuery() {
      if (state.queryThrows) throw new Error('component not ready');
      const query = {
        in() { return query; },
        select(selector) {
          assert.equal(selector, '#qr-canvas');
          return query;
        },
        fields(fields) {
          assert.equal(fields.node, true);
          return { exec(callback) { state.callback = callback; callback(state.node ? [{ node: state.node }] : []); } };
        },
      };
      return query;
    },
  };
  Object.assign(inst, definition.methods);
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
    const result = qr.encodeSampleQr(invalid);
    assert.equal(result.status, 'failed');
    assert.equal(result.reason, 'invalid_payload');
    assert.equal(result.message, '样品码数据格式不正确');
  }
});

it('超容量 payload 报容量错误', () => {
  const result = qr.encodeSampleQr('x'.repeat(4000));
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'payload_too_long');
  assert.equal(result.message, '样品码数据超出二维码容量');
});

it('同一 payload 编码稳定，不同 payload 编码不同', () => {
  const first = qr.encodeSampleQr(firstPayload);
  const again = qr.encodeSampleQr(firstPayload);
  const other = qr.encodeSampleQr(secondPayload);
  assert.equal(first.status, 'ready');
  assert.deepEqual(first.modules, again.modules);
  assert.notDeepEqual(first.modules, other.modules);
});

it('矩阵是可识别的二维码符号：定位图案、静区和版本尺寸', () => {
  const matrix = qr.encodeSampleQr(firstPayload);
  assert.equal(matrix.status, 'ready');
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
  const matrix = qr.encodeSampleQr(firstPayload);
  const size = 417;
  const { context, operations } = capture();
  const render = qr.renderQr(context, matrix, { size });
  assert.equal(render.status, 'ready');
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
  const matrix = qr.encodeSampleQr(firstPayload);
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
  const matrix = qr.encodeSampleQr(firstPayload);
  const size = 410;
  const { context, operations } = capture();
  assert.equal(qr.renderQr(context, matrix, { size }).status, 'ready');
  const decoded = jsQR(rasterize(operations, size), size, size);
  assert.ok(decoded, '解码器没有找到二维码');
  assert.equal(decoded.data, firstPayload);
});

decodes('居中留边绘制不改变扫码结果', () => {
  const matrix = qr.encodeSampleQr(secondPayload);
  const size = 417;
  const { context, operations } = capture();
  assert.equal(qr.renderQr(context, matrix, { size }).status, 'ready');
  const decoded = jsQR(rasterize(operations, size), size, size);
  assert.ok(decoded, '解码器没有找到二维码');
  assert.equal(decoded.data, secondPayload);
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
  assert.equal(node.operations.length, darkness(qr.encodeSampleQr(firstPayload)) + 1);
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
  inst.properties.payload = 'x'.repeat(4000);
  inst.scheduleRender();
  assert.equal(inst.data.status, 'failed');
  assert.equal(inst.data.message, '样品码数据超出二维码容量');
  staleCallback([{ node }]);
  assert.equal(inst.data.status, 'failed');
});

it('组件注册的就是导出的同一份定义', () => {
  assert.equal(registered, qr.componentOptions);
  assert.equal(registered.properties.payload.type, String);
  assert.equal(registered.properties.size.value, qr.DEFAULT_SIZE);
});
