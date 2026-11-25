const { admitFixtureMembers }: { admitFixtureMembers(payload: string): string } = require('../scripts/demo/phone-fixture.cts');
/**
 * 演示数据种子的业务回归：可重复生成，以及样品码留给服务端按需补齐。
 *
 * 种子由真实 handler 重放真实命令生成（`scripts/demo/generate.cjs`）。CDPF-25 让
 * `saveSample` 在建档那一次提交里发现场随机码，重放产物因此每次不同，把「同一版本
 * 两次生成逐字节一致」压成 8/9。回归的修法不是让服务端发码变确定，而是让离线种子
 * 保持「样品码功能上线之前」的历史形状：没有 `sampleQrTokens`，码在第一次取码时由
 * 服务端随机补发。这个文件同时钉住两侧：种子仍可重复，生产发码仍是随机且按需。
 *
 * 运行时需要 Node 的类型剥离能力（Node 24，或 22.18 以上），与 `tests/sample-qr.test.ts` 一致。
 */

interface SampleSeedDoc {
  sampleQrTokens?: Record<string, string>;
  state: { samples: Array<{ id: string }> };
  demo?: { digest?: string };
}

interface SeedBuild {
  payload: string;
  ticks?: unknown;
}

interface HandlerEnvelope {
  ok: boolean;
  code?: string;
  message?: string;
  data?: unknown;
}

interface HandlerDoc {
  revision: number;
  payload: string;
}

interface SampleQrReply {
  payload: string;
  created: boolean;
}

type Handler = (
  event: { action: string; args: unknown[] },
  context: { APPID: string; OPENID: string; ENV: string },
) => Promise<HandlerEnvelope>;

type SampleQrModule = {
  createHandler(options: Record<string, unknown>): Handler;
  APP_ID: string;
};

const test: { (name: string, run: () => Promise<void>): void } = require('node:test');
const assert: {
  equal(actual: unknown, expected: unknown, message?: string): void;
  notEqual(actual: unknown, expected: unknown, message?: string): void;
  deepEqual(actual: unknown, expected: unknown, message?: string): void;
  match(value: string, pattern: RegExp, message?: string): void;
} = require('node:assert/strict');
const { buildSeed }: { buildSeed(): Promise<SeedBuild> } = require('../scripts/demo/generate.cjs');
const { IDENTITIES }: { IDENTITIES: Record<string, string> } = require('../scripts/demo/manifest.cjs');
const handler: SampleQrModule = require('../cloudfunctions/sencheWarehouse/handler');

const SAMPLE_QR_PAYLOAD = /^SENCHE:SQ1:[0-9a-f]{32}$/;

function parseDoc(payload: string): SampleSeedDoc {
  return JSON.parse(payload) as SampleSeedDoc;
}

/** 把种子文档原样喂给真实 handler：读到的就是种子，提交照常递增 revision。 */
function replayWorld(seed: SeedBuild) {
  let doc: HandlerDoc = { revision: 7, payload: admitFixtureMembers(seed.payload) };
  const create = handler.createHandler({
    allowLegacyEnrollment: true,
    env: {},
    read: async () => ({ revision: doc.revision, payload: doc.payload }),
    commit: async (revision: number, payload: string) => {
      if (doc.revision !== revision) return false;
      doc = { revision: revision + 1, payload };
      return true;
    },
  });
  const call = async (action: string, args: unknown[] = []): Promise<HandlerEnvelope> =>
    create({ action, args }, { APPID: handler.APP_ID, OPENID: IDENTITIES.admin, ENV: 'isolated-test-env' });
  const run = async (action: string, args: unknown[] = []): Promise<unknown> => {
    const envelope = await call(action, args);
    assert.equal(envelope.ok, true, envelope.message);
    return envelope.data;
  };
  return { call, run, doc: () => doc, tokens: () => parseDoc(doc.payload).sampleQrTokens || {} };
}

test('the demo seed generates byte-identically and carries no sample codes', async () => {
  const first = await buildSeed();
  const second = await buildSeed();
  assert.equal(first.payload, second.payload, '两次生成的 payload 不一致');
  const seed = parseDoc(first.payload);
  // 历史样品：只有 state，没有码映射；演示与彩排因此走真实的按需补码
  assert.equal(Object.hasOwn(seed, 'sampleQrTokens'), false, '种子带有样品码映射');
  assert.equal(seed.state.samples.length, 8, '演示种子样品数变化');
});

test('a seeded historical sample gets its code from the server on first open', async () => {
  const seed = await buildSeed();
  const sampleId = parseDoc(seed.payload).state.samples[0].id;
  const world = replayWorld(seed);
  const before = world.doc().revision;
  const minted = await world.run('getOrCreateSampleQr', [sampleId]) as SampleQrReply;
  assert.match(minted.payload, SAMPLE_QR_PAYLOAD);
  assert.equal(minted.created, true, '缺码的种子样品应按需补码');
  assert.equal(world.doc().revision, before + 1, '补码应只提交一次');
  assert.deepEqual(Object.keys(world.tokens()), [sampleId], '补码只写这一条映射');
  // 补上的码立刻可用，且第二次取码不写库
  assert.deepEqual(await world.run('resolveCode', [minted.payload]), { kind: 'sample', sampleId });
  const settled = world.doc().revision;
  assert.deepEqual(await world.run('getOrCreateSampleQr', [sampleId]), { payload: minted.payload, created: false });
  assert.equal(world.doc().revision, settled, '已有码的取码不应涨 revision');
});

test('sample codes stay server-side random instead of derived from the sample id', async () => {
  const first = await buildSeed();
  const second = await buildSeed();
  const sampleId = parseDoc(first.payload).state.samples[0].id;
  const left = replayWorld(first);
  const right = replayWorld(second);
  const a = await left.run('getOrCreateSampleQr', [sampleId]) as SampleQrReply;
  const b = await right.run('getOrCreateSampleQr', [sampleId]) as SampleQrReply;
  // 同一份种子、同一个样品编号，两次独立补码必须给出不同的码：令牌来自 randomBytes，
  // 不是从样品编号确定性派生，所以离线种子的可重复不等于线上码可预测。
  assert.notEqual(a.payload, b.payload, '两个世界为同一编号发出了相同的码');
  assert.match(a.payload, SAMPLE_QR_PAYLOAD);
  assert.match(b.payload, SAMPLE_QR_PAYLOAD);
  // 写进仓库文档的映射也各是各自那份，没有固定令牌被注入
  assert.equal(left.tokens()[sampleId], a.payload.slice('SENCHE:SQ1:'.length));
  assert.equal(right.tokens()[sampleId], b.payload.slice('SENCHE:SQ1:'.length));
});
