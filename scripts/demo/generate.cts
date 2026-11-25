// Replays real business commands through the real cloud handler with an in-memory
// document, so the seeded payload is exactly what production commands produce:
// codes, unit numbers, receipts, exceptions, logs and idempotency records included.
// Offline only: no cloud SDK, no credentials, no network.

const { createHash } = require('node:crypto');
const { createHandler, APP_ID } = require('../../cloudfunctions/sencheWarehouse/handler');
const { validateState } = require('../../cloudfunctions/sencheWarehouse/warehouse');
const demoTarget = require('../../config/demo-target.json');
const { installClock } = require('./clock.cjs');
const { IDENTITIES, RUN_ID, USERS, SHELVES, UNCLAIMED } = require('./manifest.cjs');

const { admitFixtureMembers, admittedFixtureDocument } = require('./phone-fixture.cts');

const DEMO_VERSION = 1;
const CARRIERS = { a: '顺丰速运', b: '圆通速递', c: '京东物流' };

function parsePayload(payload, source) {
  try {
    return JSON.parse(payload);
  } catch (error) {
    throw new Error(`${source} 的 payload 不是有效 JSON：${error.message}`);
  }
}

function createHarness() {
  const adminName = USERS.find((user) => user.slot === 'admin').name;
  let doc = admittedFixtureDocument(IDENTITIES.admin, adminName);
  const handler = createHandler({
    // This handler instance uses only the in-memory fixture store.
    allowLegacyEnrollment: true,
    env: {},
    read: async () => structuredClone(doc),
    commit: async (revision, payload) => {
      if (doc.revision !== revision) return false;
      doc = { revision: revision + 1, payload: admitFixtureMembers(payload) };
      return true;
    },
  });

  async function call(slot, action, ...args) {
    const openId = IDENTITIES[slot];
    if (!openId) throw new Error(`未定义离线身份槽位：${slot}`);
    const response = await handler({ action, args }, { APPID: APP_ID, OPENID: openId, ENV: 'isolated-test-env' });
    if (!response.ok) {
      throw Object.assign(new Error(`${slot}.${action} 被拒绝：${response.code} ${response.message}`), { code: response.code });
    }
    return response.data;
  }

  function patch(mutator) {
    const data = parsePayload(doc.payload, '内存文档');
    mutator(data);
    doc = { ...doc, payload: JSON.stringify(data) };
  }

  return { call, doc: () => doc, patch };
}

function note(ledger, scenarioKey, extras) {
  ledger[scenarioKey] = { ...(ledger[scenarioKey] || {}), ...extras };
}

async function createSample(call, ledger, key, slot, fields, requestId) {
  const { workspace: scope } = await call(slot, 'getSnapshot');
  const intent = { intent: 'createNew', scope };
  const review = await call(slot, 'reviewCreate', fields, requestId, intent);
  if (review.status !== 'pending') throw new Error(`演示档案 ${key} 的规格或候选需要重新核对`);
  const sample = await call(slot, 'saveSample', fields, '', requestId, intent);
  if (!sample.id) throw new Error(`演示寄样 ${key} 未建档`);
  note(ledger, key, { sampleId: sample.id, code: sample.code, typeCode: sample.typeCode, ownerId: sample.ownerId, quantity: sample.quantity });
  return sample;
}

async function buildSeed({ start, stepMinutes } = {}) {
  const clock = installClock({ start, stepMinutes });
  try {
    const harness = createHarness();
    const { call } = harness;
    const ledger = {};

    // 1. Bootstrap the warehouse (admin identity), then seed shelf configuration.
    await call('admin', 'getSnapshot');
    harness.patch((data) => { data.state.shelves = structuredClone(SHELVES); });

    // 2. Members through the real addUser command.
    const users = { admin: 'admin' };
    for (const user of USERS.filter((v) => v.slot !== 'admin')) {
      const created = await call('admin', 'addUser', {
        name: user.name, role: user.role, department: user.department, openId: IDENTITIES[user.slot],
      });
      users[user.slot] = created.id;
    }

    // 3. 待寄出：采购 A 建档，未交寄。
    await createSample(call, ledger, 'pending', 'buyerA', {
      name: '轻量随行保温杯', brand: '山野造物', spec: '350 mL / 银色', category: ['家居生活', '杯壶器皿'],
      supplier: '山野造物（演示供方）', quantity: 3, carrier: CARRIERS.a, trackingNo: 'SF-DEMO-1001',
      description: '演示数据：待寄出场景，尚未交寄。',
      sellingPoints: '双层真空保温；轻量杯身；食品接触级内胆', images: [],
    }, 'demo-create-pending-0001');

    // 4. 在途：采购 B 建档并确认寄出。
    const transit = await createSample(call, ledger, 'transit', 'buyerB', {
      name: '原味燕麦曲奇礼盒', brand: '麦田食集', spec: '原味 / 180 g', category: ['食品饮料', '休闲零食'],
      supplier: '麦田食集（演示供方）', quantity: 4, carrier: CARRIERS.b, trackingNo: 'YT-DEMO-2001',
      description: '演示数据：已寄出未到货，可用于核收与运单查询。',
      sellingPoints: '整粒燕麦；独立小包装；下午茶分享装', images: [],
    }, 'demo-create-transit-0001');
    await call('buyerB', 'shipSample', transit.id);

    // 5. 分次到货：申报 5，首批 2，剩 3 在途并保留开放短少数异常。
    const partial = await createSample(call, ledger, 'partial', 'buyerA', {
      name: '棉麻抽绳收纳袋', brand: '素物生活', spec: '原麻色 / 30 × 40 cm', category: ['家居生活', '家纺收纳'],
      supplier: '素物生活（演示供方）', quantity: 5, carrier: CARRIERS.a, trackingNo: 'SF-DEMO-1002',
      description: '演示数据：分两次到货，首批 2 件已上架。',
      sellingPoints: '天然棉麻；可重复使用；多尺寸组合', images: [],
    }, 'demo-create-partial-0001');
    await call('buyerA', 'shipSample', partial.id);
    await call('admin', 'receiveSamples', [{ id: partial.id, quantity: 2, shelfId: 'shelf-b', note: '首批到 2 件，其余 3 件在途' }], 'demo-receipt-partial-0001');

    // 6. 全收在库：管理员建档（含敏感成本/联系人），分两次收到两个库位。
    const stored = await createSample(call, ledger, 'stored', 'admin', {
      name: '磨砂玻璃冷水壶', brand: '山野造物', spec: '磨砂 / 1.2 L', category: ['家居生活', '杯壶器皿'],
      supplier: '山野造物（演示供方）', quantity: 4, carrier: CARRIERS.c, trackingNo: 'JD-DEMO-3001',
      description: '演示数据：两库位、四单件全部在库，含管理员敏感字段。',
      sellingPoints: '高硼硅玻璃；大容量；耐冷热温差', images: [],
      cost: '38.00', contact: '供方客服（演示）',
    }, 'demo-create-stored-0001');
    await call('admin', 'shipSample', stored.id);
    await call('admin', 'receiveSamples', [{ id: stored.id, quantity: 2, shelfId: 'shelf-a', note: '首箱 2 件完好' }], 'demo-receipt-stored-0001');
    await call('admin', 'receiveSamples', [{ id: stored.id, quantity: 2, shelfId: 'shelf-c' }], 'demo-receipt-stored-0002');
    const storedDetail = await call('admin', 'getSample', stored.id);
    const storedExc = storedDetail.exceptions.find((e) => e.kind === 'quantity' && e.status === 'open');
    if (!storedExc) throw new Error('全收到货未生成数量异常，schema 行为已变化');
    await call('admin', 'resolveException', storedExc.id, { resolution: '第二批 2 件到齐，短少已补齐' });
    note(ledger, 'stored', { exceptionIds: [storedExc.id] });

    // 7. 已领用 + 开放异常跟进。
    const consumed = await createSample(call, ledger, 'consumed', 'buyerA', {
      name: '白茶香氛洗手液', brand: '植序', spec: '白茶 / 300 mL', category: ['个护美妆', '身体护理'],
      supplier: '植序（演示供方）', quantity: 3, carrier: CARRIERS.a, trackingNo: 'SF-DEMO-1003',
      description: '演示数据：已领用 1 件，库存 2 件。',
      sellingPoints: '绵密泡沫；清淡白茶香；按压泵头', images: [],
    }, 'demo-create-consumed-0001');
    await call('buyerA', 'shipSample', consumed.id);
    await call('admin', 'receiveSamples', [{ id: consumed.id, quantity: 3, shelfId: 'shelf-a' }], 'demo-receipt-consumed-0001');
    const consumedUnits = (await call('admin', 'getSample', consumed.id)).units.filter((u) => u.status === 'stored');
    await call('admin', 'disposeUnits', consumed.id, [consumedUnits[0].id], 'consumed', '选品会现场领用展示');
    const consumedExc = await call('buyerA', 'openException', consumed.id, { kind: 'other', note: '选品会反馈外盒有压痕，待供方确认' });
    await call('buyerA', 'addExceptionNote', consumedExc.id, '已联系供方，等待补寄外盒');
    note(ledger, 'consumed', { unitIds: [consumedUnits[0].id], exceptionIds: [consumedExc.id] });

    // 8. 短少结清：保留原始收货与结案记录，再通过候选版的补到命令上架一件。
    const short = await createSample(call, ledger, 'short', 'buyerB', {
      name: '冷萃乌龙茶包', brand: '见山茶事', spec: '3 g × 12 袋', category: ['食品饮料', '茶饮冲调'],
      supplier: '见山茶事（演示供方）', quantity: 5, carrier: CARRIERS.b, trackingNo: 'YT-DEMO-2002',
      description: '演示数据：申报 5 件实收 4 件，短少 1 件已结清。',
      sellingPoints: '原叶三角茶包；冷泡热泡均可；便携独立装', images: [],
    }, 'demo-create-short-0001');
    await call('buyerB', 'shipSample', short.id);
    await call('admin', 'receiveSamples', [{ id: short.id, quantity: 4, shelfId: 'shelf-b', note: '到货 4 件，短少 1 件' }], 'demo-receipt-short-0001');
    const shortExc = (await call('admin', 'getSample', short.id)).exceptions.find((e) => e.kind === 'quantity' && e.status === 'open');
    if (!shortExc) throw new Error('短收异常未生成，schema 行为已变化');
    await call('admin', 'resolveException', shortExc.id, { resolution: '供方确认短少 1 件，按短收结清', shortClose: true });
    note(ledger, 'short', { exceptionIds: [shortExc.id] });
    const closed = (await call('admin', 'getSample', short.id)).sample;
    if (closed.shortCloseSnapshot) {
      await call('admin', 'receiveLateArrival', short.id, { evidenceRef: 'DEMO-LATE-001', quantity: 1 });
      const afterArrival = await call('admin', 'getSample', short.id);
      const replacement = afterArrival.units.find((unit) => unit.arrivalKind === 'replacement');
      if (!replacement) throw new Error('补到未生成抵补单件');
      await call('admin', 'shelveLateUnit', short.id, replacement.id, 'shelf-b');
      note(ledger, 'short', { unitIds: [replacement.id] });
    }

    // 9. 退样与报废。
    const dispose = await createSample(call, ledger, 'dispose', 'buyerA', {
      name: '积雪草舒缓面膜', brand: '本初', spec: '25 mL × 5 片', category: ['个护美妆', '护肤彩妆'],
      supplier: '本初（演示供方）', quantity: 3, carrier: CARRIERS.a, trackingNo: 'SF-DEMO-1004',
      description: '演示数据：退样 1 件、报废 1 件、在库 1 件。',
      sellingPoints: '轻薄膜布；舒缓保湿；单片独立包装', images: [],
    }, 'demo-create-dispose-0001');
    await call('buyerA', 'shipSample', dispose.id);
    await call('admin', 'receiveSamples', [{ id: dispose.id, quantity: 3, shelfId: 'shelf-c' }], 'demo-receipt-dispose-0001');
    const disposeUnits = (await call('admin', 'getSample', dispose.id)).units.filter((u) => u.status === 'stored');
    await call('admin', 'disposeUnits', dispose.id, [disposeUnits[0].id], 'returned', '规格与申报不符，退回供方', `${CARRIERS.a} SF-DEMO-9901`);
    await call('admin', 'disposeUnits', dispose.id, [disposeUnits[1].id], 'scrapped', '运输挤压破损，无法上架');
    note(ledger, 'dispose', { unitIds: [disposeUnits[0].id, disposeUnits[1].id] });

    // 10. 归档：异常登记、跟进、结案后归档，历史与库存保留。
    const archived = await createSample(call, ledger, 'archived', 'buyerB', {
      name: '柔软云感洁面巾', brand: '朴日', spec: '20 × 20 cm / 60 抽', category: ['家居生活', '清洁日用'],
      supplier: '朴日（演示供方）', quantity: 2, carrier: CARRIERS.c, trackingNo: 'JD-DEMO-3002',
      description: '演示数据：异常结案后归档，历史与库存保留。',
      sellingPoints: '加厚纹理；干湿两用；抽取便携', images: [],
    }, 'demo-create-archived-0001');
    await call('buyerB', 'shipSample', archived.id);
    await call('admin', 'receiveSamples', [{ id: archived.id, quantity: 2, shelfId: 'shelf-a' }], 'demo-receipt-archived-0001');
    const archivedExc = await call('buyerB', 'openException', archived.id, { kind: 'damaged', note: '到货外箱挤压，内件完好' });
    await call('buyerB', 'addExceptionNote', archivedExc.id, '已拍照留档');
    await call('admin', 'resolveException', archivedExc.id, { resolution: '供方确认为外箱问题，结案' });
    await call('buyerB', 'deleteSample', archived.id);
    note(ledger, 'archived', { exceptionIds: [archivedExc.id] });

    // 11. 待认领包裹（无档案包裹异常）。
    const unclaimed = await call('admin', 'openUnclaimedParcel', {
      carrier: UNCLAIMED.carrier, trackingNo: UNCLAIMED.trackingNo, note: UNCLAIMED.note, assigneeId: users.admin,
    });
    note(ledger, 'unclaimed', { exceptionId: unclaimed.exception.id, parcelId: unclaimed.parcel.id });

    // 12. 人员停用与交接（被停用成员不持有样品，避免改变场景归属）。
    await call('admin', 'handoverUser', users.disabled, users.buyerA);
    note(ledger, 'membership', { users, disabledId: users.disabled });

    const data = parsePayload(harness.doc().payload, '生成结果');
    // 离线种子按「样品码功能上线前」的历史文档生成：样品都在，还没有码映射。
    // 重放期间真实 saveSample 会按生产规则用 randomBytes 发码，这些令牌每次生成都不同，
    // 会打破「同版本两次生成逐字节一致」；而演示要的正是历史样品的按需补码路径。
    // 所以只在这里清掉重放产物，不注入任何固定令牌、不改云函数的发码逻辑：
    // 真正取码时仍由服务端随机生成并落库，离线种子也不含可预测的码。
    delete data.sampleQrTokens;
    delete data.people; // Never import the synthetic identities or phone grants used by this replay.
    validateState(data.state);
    const digest = createHash('sha256').update(JSON.stringify(data.state)).digest('hex');
    data.demo = {
      runId: RUN_ID, version: DEMO_VERSION, digest,
      generatedBy: 'scripts/demo/generate.cjs', collection: demoTarget.collection, document: demoTarget.document,
    };
    const payload = JSON.stringify(data);
    return { payload, state: data.state, demo: data.demo, ledger, ticks: clock.elapsedTicks() };
  } finally {
    clock.restore();
  }
}

module.exports = { buildSeed, DEMO_VERSION };
