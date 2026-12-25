const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('../tools/node_modules/typescript');

function loadTypeScript(file) {
  const previous = require.extensions['.ts'];
  require.extensions['.ts'] = (loaded, filename) => {
    const output = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    loaded._compile(output, filename);
  };
  try {
    return require(path.resolve(file));
  } finally {
    if (previous) require.extensions['.ts'] = previous;
    else delete require.extensions['.ts'];
  }
}

const meetings = loadTypeScript('apps/miniprogram/services/meeting-api.ts');

test('meeting reads use scoped ids and signed covers', async t => {
  const server = require('../apps/miniprogram/services/server-api');
  t.mock.method(server, 'callAction', async (op, [body]) => {
    if (op === 'meetings.list') return { rows: [], ...body };
    assert.equal(body.id, 'm1');
    return { rows: [{ cover: 'photo', photoUrls: { photo: 'url' } }] };
  });
  assert.equal((await meetings.listMeetings({ page: 2, pageSize: 20 })).availability, 'ready');
  assert.equal((await meetings.getMeetingSession('m1')).session.roster[0].thumb, 'url');
  assert.equal((await meetings.searchMeetingCandidates({ meetingId: 'm1', page: 1, pageSize: 20 })).rows[0].thumb, 'url');
});

test('meeting mutations keep request keys and versions', async t => {
  const server = require('../apps/miniprogram/services/server-api');
  t.mock.method(server, 'callAction', async (op, [body, key]) => {
    assert.equal(op, 'meetings.' + key.split('-')[0]);
    if (op !== 'meetings.create') assert.equal(body.version, 1);
  });
  const draft = { name: '评审会', scheduledAt: '2026-12-25 14:00', ownerId: 'u1', note: '' };
  const writes = [
    () => meetings.createMeeting(draft, 'create-1'),
    () => meetings.updateMeeting('m1', draft, 1, 'update-1'),
    () => meetings.cancelMeeting('m1', 1, 'cancel-1'),
    () => meetings.addMeetingSamples('m1', ['s1'], 1, 'add-1'),
    () => meetings.removeMeetingSample('m1', 's1', 1, 'remove-1'),
    () => meetings.clearMeetingRoster('m1', 1, 'clear-1'),
    () => meetings.reorderMeetingRoster('m1', ['s1'], 1, 'reorder-1'),
    () => meetings.startMeeting('m1', 1, 'start-1'),
    () => meetings.saveMeetingReview('m1', 's1', {
      decision: 'selected', note: '', meetingVersion: 1, reviewVersion: null,
    }, 'review-1'),
    () => meetings.finishMeeting('m1', 1, 'finish-1'),
  ];
  for (const write of writes) await write();
});

test('meeting UI availability follows the session state machine', () => {
  let definition;
  global.Page = value => { definition = value; };
  const session = loadTypeScript('apps/miniprogram/pages/meeting-session/index.ts');
  delete global.Page;
  assert.ok(definition);
  assert.equal(session.canStartMeeting({ status: 'preparing', totalCount: 0 }), false);
  assert.equal(session.canStartMeeting({ status: 'preparing', totalCount: 1 }), true);
  assert.equal(session.canStartMeeting({ status: 'in_progress', totalCount: 1 }), false);
  assert.equal(session.canFinishMeeting({ status: 'in_progress', totalCount: 2, reviewedCount: 1 }), false);
  assert.equal(session.canFinishMeeting({ status: 'in_progress', totalCount: 2, reviewedCount: 2 }), true);
  assert.equal(session.canFinishMeeting({ status: 'finished', totalCount: 2, reviewedCount: 2 }), false);
});


test('meeting review retries keep the original request id and server counts', async t => {
  const requestIds = [];
  t.mock.method(meetings, 'saveMeetingReview', async (_id, _sampleId, _input, requestId) => {
    requestIds.push(requestId);
    throw Object.assign(new Error('产品会评审保存待后端接入'), { code: 'UI_API_PENDING', status: 501 });
  });
  let definition;
  global.Page = value => { definition = value; };
  const filename = path.resolve('apps/miniprogram/pages/meeting-session/index.ts');
  delete require.cache[filename];
  loadTypeScript(filename);
  delete global.Page;
  definition.setData = patch => Object.assign(definition.data, patch);
  definition.operationRequests = {};
  definition.reviewDrafts = {};
  definition.data.session = { id: 'm1', status: 'in_progress', version: 3, reviewedCount: 1, totalCount: 2 };
  definition.data.currentReview = { sampleId: 's1', decision: null, note: '', reviewVersion: null };
  definition.data.reviewDecision = 'selected';
  definition.data.reviewNote = '待接入';
  await definition.saveReview();
  await definition.saveReview();
  assert.equal(requestIds.length, 2);
  assert.equal(requestIds[0], requestIds[1]);
  assert.equal(definition.data.session.reviewedCount, 1);
  assert.equal(definition.data.currentReview.decision, null);
  assert.match(definition.data.reviewError, /UI_API_PENDING/);
  assert.equal(definition.data.busy, false);
});

test('supplier tab uses the mini-program lookup and never invents review status', async t => {
  const server = require('../apps/miniprogram/services/server-api');
  const { listSelectableSuppliers } = loadTypeScript('apps/miniprogram/services/supplier-api.ts');
  const row = { id: 's1', name: '供应商', riskStatus: 'risky' };
  t.mock.method(server, 'call', async path => {
    assert.equal(path, 'master/suppliers/lookup');
    return { rows: [row] };
  });
  assert.deepEqual(await listSelectableSuppliers(), [row]);
  t.mock.method(server, 'call', async () => ({ rows: [{ ...row, riskStatus: 'unknown' }] }));
  await assert.rejects(listSelectableSuppliers(), /风险状态/);
});

test('产品会空列表只保留底部新建入口，筛选无结果可清空', () => {
  const template = readFileSync('apps/miniprogram/pages/meetings/index.wxml', 'utf8');
  assert.equal(template.match(/bind:tap="openEditor"/g)?.length, 1);
  assert.match(template, /meetings-create"[\s\S]*bind:tap="openEditor"/);
  assert.match(template, /!rows.length[\s\S]*bind:tap="clearFilters"/);
});
