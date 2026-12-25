import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { permissionCode } from '../packages/constants/src/permissions.ts';
import { basicExcelSpec } from '../packages/database/src/basic-excel-import.ts';
import { buildWorkbook, inspectWorkbook } from '../packages/database/src/excel-workbook.ts';
import { sharedMiniStage, supportsSharedMiniStage } from '../packages/database/src/shared-mini-stage.ts';
import { writeFingerprint } from '../packages/database/src/stage-write.ts';

const env = 'combined-pony-d8g6eu28363d20b29';
const workspace = '65bfcd63b4754c74';
const openId = 'trusted-wx-fixture-admin';
const appId = 'wx0d1335302a36aa18';
const secret = 'shared-mini-stage-secret'.repeat(2);
const ctx = { client: 'miniprogram' as const, appId, openId };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

test('shared mini stage only routes material actions for the approved environment', () => {
  for (const action of ['samples.list', 'samples.create', 'samples.update', 'inbound.confirm', 'master.shelves.delete', 'audit.list'])
    assert.equal(supportsSharedMiniStage(env, action), true, action);
  assert.equal(supportsSharedMiniStage(env, 'excel.ledgerWorkbook'), true);
  for (const action of ['rbac.users.list', 'rbac.users.create', 'getSnapshot', 'auth.exchange'])
    assert.equal(supportsSharedMiniStage(env, action), false, action);
  assert.equal(supportsSharedMiniStage('other-environment', 'samples.list'), false);
});

test('shared mini stage verifies identity and preserves write idempotency', async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const request: typeof fetch = async (url, options) => {
    const body = JSON.parse(String(options?.body));
    calls.push({ url: String(url), body });
    assert.ok(String(url).endsWith('/rpc/senche_native_material_v1'));
    return Response.json({ id: 'sample', version: 3 });
  };
  const input = { id: 'sample', version: 2, name: '更新' };
  const result = await sharedMiniStage(
    { action: 'samples.update', args: [input, 'update-1'] },
    ctx, workspace, 'service-key', secret, request,
  );
  assert.deepEqual(result, { ok: true, data: { id: 'sample', version: 3 } });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, {
    workspace,
    app_id: appId,
    identity_hash: hash(appId + ':' + openId),
    operation: 'samples.update',
    input,
    request_key: 'update-1',
    fingerprint: writeFingerprint(input, secret),
  });
});

test('shared mini stage maps reads without write idempotency fields', async () => {
  let material: Record<string, unknown> | undefined;
  const request: typeof fetch = async (url, options) => {
    const body = JSON.parse(String(options?.body));
    material = body;
    return Response.json({ rows: [], page: 1, pageSize: 200, hasMore: false });
  };
  const result = await sharedMiniStage(
    { action: 'samples.list', args: [{ pageSize: 200 }] },
    ctx, workspace, 'service-key', secret, request,
  );
  assert.equal(result.ok, true);
  assert.deepEqual(material, {
    workspace,
    app_id: appId,
    identity_hash: hash(appId + ':' + openId),
    operation: 'samples.list',
    input: { pageSize: 200 },
    request_key: null,
    fingerprint: null,
  });
});

test('sample pages sign only photo IDs from visible rows and preserve storage IDs', async () => {
  const photo = (name: string) => `cloud://${env}.photo-bucket/material/${workspace}/${name}`;
  const visible = photo('front');
  const inaccessible = photo('missing');
  const spoofed = photo('requested-by-client');
  const unrelated = photo('not-a-product-photo');
  const foreign = 'cloud://another-environment.photo-bucket/material/foreign';
  const url = 'https://storage.example.invalid/front';
  const items = [
    { id: 'first', material: { productImages: [visible, inaccessible, foreign], qualifications: [unrelated], quantity: 2 } },
    { id: 'second', material: { productImages: [visible] } },
    { id: 'blind' },
  ];
  const body = { rows: items, page: 1, pageSize: 200, hasMore: false };
  const request: typeof fetch = async (_, options) => {
    const payload = JSON.parse(String(options?.body));
    return Response.json(payload.operation === 'samples.detail' ? items[0] : body);
  };
  const batches: string[][] = [];
  const sign = async (fileIds: string[]) => {
    batches.push(fileIds);
    return new Map([[visible, url], [spoofed, 'https://storage.example.invalid/spoofed']]);
  };
  const photos = { [visible]: url };
  for (const action of ['samples.list', 'samples.pool']) {
    const result = await sharedMiniStage(
      { action, args: [{ fileId: spoofed }] }, ctx, workspace, 'service-key', secret, request, undefined, sign,
    );
    assert.deepEqual(result, { ok: true, data: {
      ...body, rows: [{ ...items[0], photoUrls: photos }, { ...items[1], photoUrls: photos }, items[2]],
    } });
  }
  const detail = await sharedMiniStage(
    { action: 'samples.detail', args: [{ id: 'first', fileId: spoofed }] },
    ctx, workspace, 'service-key', secret, request, undefined, sign,
  );
  assert.deepEqual(detail, { ok: true, data: { ...items[0], photoUrls: photos } });
  assert.deepEqual(batches, [[visible], [visible], [visible, inaccessible]]);
});

test('sample photo signing uses SDK-sized batches and tolerates a failed batch', async () => {
  const ids = Array.from({ length: 51 }, (_, index) => `cloud://${env}.photo-bucket/material/${workspace}/${index}`);
  const rows = ids.map((fileId, index) => ({ id: `sample-${index}`, material: { productImages: [fileId] } }));
  const request: typeof fetch = async () => Response.json({ rows });
  const batches: string[][] = [];
  const sign = async (fileIds: string[]) => {
    batches.push(fileIds);
    if (fileIds.length === 50) throw new Error('storage unavailable');
    return new Map([[fileIds[0], 'https://storage.example.invalid/last']]);
  };
  const result = await sharedMiniStage(
    { action: 'samples.list', args: [{}] }, ctx, workspace, 'service-key', secret, request, undefined, sign,
  );
  assert.deepEqual(result, { ok: true, data: { rows: rows.map((row, index) => ({
    ...row, photoUrls: index === 50 ? { [ids[50]]: 'https://storage.example.invalid/last' } : {},
  })) } });
  assert.deepEqual(batches, [ids.slice(0, 50), ids.slice(50)]);
});

test('shared mini stage rejects an identity mismatch before the business call', async () => {
  let calls = 0;
  const request: typeof fetch = async () => {
    calls += 1;
    return Response.json({ identity: hash('another-openid-fixture') });
  };
  const result = await sharedMiniStage(
    { action: 'samples.list', args: [{}] }, { ...ctx, appId: 'invalid' }, workspace, 'service-key', secret, request,
  );
  assert.deepEqual(result, { ok: false, status: 401, code: 'UNAUTHORIZED', message: '登录已失效，请重新登录' });
  assert.equal(calls, 0);
});

test('mini ledger previews and exports the same server-side filters and rejects a stale revision', async () => {
  const query = { scope: 'single', sampleId: 'one-sample' };
  const rows = [{ productCode: 'S-1', name: '保温杯', status: 'stored' }];
  const calls: { operation: string; input: unknown; request_key: unknown }[] = [];
  let revision = 'a'.repeat(64);
  const request: typeof fetch = async (_, options) => {
    const body = JSON.parse(String(options?.body));
    calls.push(body);
    if (body.operation === 'excel.ledgerOptions') return Response.json({ categories: [], owners: [], shelves: [], blind: false });
    return Response.json({ rows, total: 1, limit: 500, revision });
  };
  const call = (action: string, input: unknown) => sharedMiniStage(
    { action, args: [input] }, ctx, workspace, 'service-key', secret, request,
  );
  const choices = await call('excel.ledgerOptions', {});
  assert.deepEqual(choices, { ok: true, data: { categories: [], owners: [], shelves: [], blind: false } });
  const preview = await call('excel.ledgerPreview', { query });
  assert.deepEqual(preview, { ok: true, data: { total: 1, limit: 500, revision, previewToken: revision,
    preview: [{ code: 'S-1', name: '保温杯', status: '核收结算' }] } });
  const download = { query, previewToken: revision };
  const workbook = await call('excel.ledgerWorkbook', download);
  assert.ok(workbook.ok && 'base64' in workbook.data);
  const { base64, bytes, count, fileName } = workbook.data as { base64: string; bytes: number; count: number; fileName: string };
  assert.equal(count, 1);
  assert.match(fileName, /^样品台账_\d{14}\.xlsx$/);
  assert.equal(Buffer.from(base64, 'base64').length, bytes);
  assert.equal(Buffer.from(base64, 'base64').subarray(0, 4).toString('hex'), '504b0304');
  revision = 'b'.repeat(64);
  const stale = await call('excel.ledgerWorkbook', download);
  assert.equal(!stale.ok && stale.code, 'EXPORT_STALE');
  assert.deepEqual(calls.map(({ operation, input, request_key }) => [operation, input, request_key]), [
    ['excel.ledgerOptions', {}, null],
    ['excel.miniLedger', { query, preview: true }, null],
    ['excel.miniLedger', { query, preview: false }, null],
    ['excel.miniLedger', { query, preview: false }, null],
  ]);
});

test('shared mini stage preserves gateway business errors and rejects bad arguments offline', async () => {
  const request: typeof fetch = async url => {
    return Response.json({ code: 'P0001', message: 'VERSION_CONFLICT' }, { status: 400 });
  };
  const conflict = await sharedMiniStage(
    { action: 'samples.update', args: [{ id: 'sample', version: 2 }, 'update-1'] },
    ctx, workspace, 'service-key', secret, request,
  );
  assert.deepEqual(conflict, { ok: false, status: 409, code: 'VERSION_CONFLICT', message: '记录已更新，请刷新后重试' });

  const noRequest: typeof fetch = async () => { throw new Error('unexpected network request'); };
  assert.equal((await sharedMiniStage(
    { action: 'samples.create', args: [{ name: '缺少幂等键' }] }, ctx, workspace, 'service-key', secret, noRequest,
  )).code, 'INVALID_ARGUMENT');
  assert.equal((await sharedMiniStage(
    { action: 'rbac.users.list', args: [{}] }, ctx, workspace, 'service-key', secret, noRequest,
  )).code, 'INVALID_ARGUMENT');
  assert.equal((await sharedMiniStage(
    { action: 'samples.list', args: [{}] }, ctx, workspace, undefined, secret, noRequest,
  )).code, 'AUTH_SETUP');
});

test('native Excel validates the member before download and only sends parsed rows to the gateway', async () => {
  const actor = 'workspace-admin';
  const otherActor = 'another-workspace-admin';
  const bucket = 'test-bucket';
  const receiptUrl = 'https://storage.example.invalid/receipt.xlsx';
  let currentActor = actor;
  let canImport = true;
  const context = {
    rows: [{
      sampleId: 'sample-1', sampleCode: 'X001', expectedVersion: 1,
      values: { sample_code: 'X001', name: '旧名称' },
      visibleKeys: ['sample_code', 'name'], editableKeys: ['name'],
    }],
    choices: { supplier_id: [], category_id: [] },
  };
  const operations: { operation: string; input: Record<string, unknown>; request_key?: string }[] = [];
  const request: typeof fetch = async (url, options) => {
    const input = JSON.parse(String(options?.body));
    if (String(url).endsWith('/rpc/senche_native_auth_v1')) {
      return Response.json({
        user: { id: currentActor, name: '仓库管理员', dept_id: null },
        identity: input.identity_hash,
        access: [{
          id: canImport ? permissionCode.sampleImportXlsx : permissionCode.sampleListView,
          name: '权限', type: 'action', parent_id: null, client_scope: 'miniprogram', role_id: 'manager',
        }],
      });
    }
    assert.ok(String(url).endsWith('/rpc/senche_native_material_v1'));
    operations.push(input);
    if (input.operation === 'excel.templateContext') return Response.json(context);
    if (input.operation === 'excel.previewImport') {
      return Response.json({ jobId: input.input.jobId, total: 1, passed: 1, failed: 0 });
    }
    assert.equal(input.operation, 'excel.commitImport');
    return Response.json({ jobId: input.input.jobId, status: 'committed', committed: 1 });
  };
  let bytes = Buffer.from('not a workbook');
  const downloads: string[] = [];
  const uploads: string[] = [];
  const storage = {
    bucket, physicalBucket: 'physical', secret,
    async download(fileId: string) {
      downloads.push(fileId);
      return bytes;
    },
    async upload(path: string, receipt: Buffer) {
      assert.ok(receipt.length > 0);
      uploads.push(path);
      return 'cloud://receipt/preview.xlsx';
    },
    async url(fileId: string) {
      assert.equal(fileId, 'cloud://receipt/preview.xlsx');
      return receiptUrl;
    },
  };
  const invoke = (action: string, args: unknown[], client = ctx) =>
    sharedMiniStage({ action, args }, client, workspace, 'service-key', secret, request, storage);

  canImport = false;
  assert.partialDeepStrictEqual(await invoke('excel.reserveImport', [{}]), { ok: false, code: 'FORBIDDEN' });
  canImport = true;
  const reserved = await invoke('excel.reserveImport', [{}]);
  assert.ok(reserved.ok && 'cloudPath' in reserved.data && 'fileId' in reserved.data && 'ticket' in reserved.data);
  const { cloudPath, fileId, ticket } = reserved.data;
  assert.match(cloudPath, /^test-bucket\/excel\/65bfcd63b4754c74\/incoming\/trusted-wx-fixture-admin\/.+\.xlsx$/);
  assert.equal(fileId, 'cloud://' + env + '.physical/' + cloudPath);
  assert.equal(typeof ticket, 'string');
  const previewArgs = [{ fileId, ticket }, 'preview-123'];

  currentActor = otherActor;
  assert.partialDeepStrictEqual(await invoke('excel.previewImport', previewArgs), { ok: false, code: 'FORBIDDEN' });
  currentActor = actor;
  assert.partialDeepStrictEqual(await invoke('excel.previewImport', previewArgs, { ...ctx, openId: 'trusted-wx-fixture-another' }), {
    ok: false, code: 'FORBIDDEN',
  });
  assert.deepEqual(downloads, []);
  assert.deepEqual(operations, []);

  assert.partialDeepStrictEqual(await invoke('excel.previewImport', previewArgs), { ok: false, code: 'WORKBOOK_INVALID', status: 400 });
  assert.deepEqual(downloads, [fileId]);
  assert.deepEqual(uploads, []);
  assert.deepEqual(operations, []);

  const template = await buildWorkbook(basicExcelSpec(workspace, actor, context), context.rows, secret);
  const { sheet } = await inspectWorkbook(template, secret);
  sheet.getCell('B2').value = '新名称';
  bytes = Buffer.from(await sheet.workbook.xlsx.writeBuffer());
  const preview = await invoke('excel.previewImport', previewArgs);
  assert.ok(preview.ok && 'jobId' in preview.data);
  const { jobId } = preview.data;
  assert.partialDeepStrictEqual(preview.data, {
    total: 1, passed: 1, failed: 0, receiptUrl,
    rows: [{ rowNumber: 2, status: 'valid', field_diffs: [{ field: 'name', before: '旧名称', after: '新名称' }] }],
  });
  assert.equal(uploads.length, 1);
  const commit = await invoke('excel.commitImport', [{ jobId, commitMode: 'atomic' }, 'commit-123']);
  assert.deepEqual(commit, { ok: true, data: { jobId, status: 'committed', committed: 1 } });
  assert.deepEqual(operations.map(input => [input.operation, input.request_key]), [
    ['excel.templateContext', null], ['excel.previewImport', 'preview-123'], ['excel.commitImport', 'commit-123'],
  ]);
  assert.deepEqual(operations[0].input, { sampleIds: ['sample-1'], expectedActor: actor });
  assert.equal(operations[1].input.fileHash, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(operations[1].input.expectedActor, actor);
  assert.ok(!('ticket' in operations[1].input) && !('fileId' in operations[1].input));
});

test('meeting thumbnails include the first product shot after a label, without signing extra photos for other rows', async () => {
  const ids = ['label', 'shot', 'other'].map(name => `cloud://${env}.photo-bucket/material/${workspace}/${name}`);
  const material = { productImages: ids, photoKinds: ['标签', '样品实拍', '样品实拍'] };
  const rows = [{ material, preparationStatus: 'ready' }, { material, preparationStatus: 'preparing', selectionMeetingReady: true }, { material, preparationStatus:'preparing', selectionMeetingReady:false }];
  const result = await sharedMiniStage(
    { action: 'samples.list', args: [{}] }, ctx, workspace, 'service-key', secret,
    async () => Response.json({ rows }), undefined,
    async files => new Map(files.map(id => [id, 'signed-' + id])),
  );
  assert.deepEqual(result, { ok: true, data: { rows: rows.map((row, index) => ({
    ...row, photoUrls: Object.fromEntries(ids.slice(0, index === 2 ? 1 : 2).map(id => [id, 'signed-' + id])),
  })) } });
});

test('selection gateway restricts workflow writes and verifies the native identity route', async () => {
  assert.equal(supportsSharedMiniStage(env, 'workflow.currentNode'), true);
  assert.equal(supportsSharedMiniStage('other-environment', 'workflow.executeAction'), false);
  const input = { sampleId: 'sample', nodeKey: 'N4_CONFIRM_MEETING', actionType: 'submit', expectedVersion: 1 };
  let calls = 0;
  const request: typeof fetch = async (url, options) => {
    calls++;
    assert.match(String(url), /\/rpc\/senche_selection_v1$/);
    const body = JSON.parse(String(options?.body));
    assert.ok(Object.values(body).includes(hash(appId + ':' + openId)));
    assert.ok(Object.values(body).includes(appId));
    assert.ok(!JSON.stringify(body).includes(openId));
    return Response.json({ code: 'P0001', message: 'FORBIDDEN' }, {status: 400});
  };
  const run = (args: unknown[]) => sharedMiniStage(
    {action:'workflow.executeAction',args}, ctx, workspace, 'service-key', secret, request,
  );
  assert.equal((await run([input,''])).ok,false);
  assert.equal(calls,0);
  assert.equal((await run([input,'workflow-1'])).ok,false);
  assert.equal(calls,1);
});

test('selection gateway preserves business errors before committing a workflow change', async () => {
  const run = async (action: string, nodeKey: string, actionType: string, payload = {}) => {
    const input = { sampleId: 'sample', nodeKey, actionType, expectedVersion: 1, payload };
    const node = {
      node_key: nodeKey, form_version_id: 'form', allowed_actions: ['submit'],
      field_permissions: { destination_address: 'editable' },
    };
    const field = {
      field_key: 'destination_address', label: '目的仓地址', type: 'text',
      storage_target: 'extra:destination_address', validation: { required: true },
    };
    const snapshot = {
      actor: { userId: 'manager' }, roleIds: ['warehouse_manager'],
      permissions: ['sample:list:view', permissionCode.workflowNodeSubmit, permissionCode.workflowNodeApprove],
      contexts: {
        instances: [{ id: 'i', sample_id: 'sample', version_id: 'v', current_node_key: nodeKey, state: { activeNodes: [nodeKey], completedNodes: [] } }],
        versions: [{ id: 'v', definition_id: 'standard-sample-v21', graph: { nodes: [node] } }],
        forms: [{ id: 'form', snapshot: { fields: [field] } }],
        samples: [{ id: 'sample', version: 1 }],
        tasks: [{ instance_id: 'i', node_id: nodeKey, assignee_user_id: 'manager', status: 'active' }],
        categoryPaths: [],
      },
    };
    let calls = 0;
    const result = await sharedMiniStage(
      { action, args: action === 'workflow.executeAction' ? [input, 'workflow-2'] : [input] },
      ctx, workspace, 'service-key', secret, async () => {
        calls++;
        return Response.json({ snapshot, stamp: 'first' });
      },
    );
    assert.equal(calls, 1);
    return result;
  };
  assert.deepEqual(await run('workflow.executeAction', 'N6E_LOGISTICS', 'submit'), {
    ok: false, status: 422, code: 'FIELD_REQUIRED', message: '请填写目的仓地址',
  });
  assert.deepEqual(await run('workflow.executeAction', 'N7_EXEC_OFFICE', 'reject'), {
    ok: false, status: 422, code: 'COMMENT_REQUIRED', message: '退回必须填写原因',
  });
  assert.deepEqual(await run('workflow.previewFields', 'N6A_BUYER_DETAIL', 'submit', { unknown: 1 }), {
    ok: false, status: 403, code: 'FIELD_UNKNOWN', message: '字段不存在',
  });
});

test('selection gateway keeps unexpected snapshot failures private', async () => {
  const result = await sharedMiniStage(
    { action: 'workflow.currentNode', args: [{ sampleId: 'sample' }] },
    ctx, workspace, 'service-key', secret, async () => Response.json({ snapshot: {} }),
  );
  assert.deepEqual(result, { ok: false, status: 503, code: 'UNAVAILABLE', message: '暂时无法连接仓库，请重试' });
});

test('mini signs only the attachment authorized by the storage RPC', async () => {
  const file = 'cloud://' + env + '.bucket/material/office';
  const download = (request: typeof fetch) => sharedMiniStage(
    { action: 'uploads.download', args: [{ object_key: file }] }, ctx, workspace, 'service-key', secret,
    request, undefined, async keys => {
      assert.deepEqual(keys, [file]);
      return new Map([[file, 'https://storage.example.invalid/office']]);
    },
  );
  const metadata = { object_key: file, mime: 'application/msword', bytes: 40 };
  assert.deepEqual(await download(async () => Response.json(metadata)), {
    ok: true, data: { ...metadata, url: 'https://storage.example.invalid/office' },
  });
  assert.equal((await download(async () => Response.json({ message: 'FORBIDDEN' }, { status: 403 }))).ok, false);
});

test('dossier dispatch separates writes from reads and signs only projected attachments', async () => {
  const file = 'cloud://' + env + '.bucket/inspection.jpg';
  const requests: Record<string, unknown>[] = [];
  const signed: string[] = [];
  const run = (action: string, op: string, attachmentKey?: string, key?: string) =>
    sharedMiniStage({
      action,
      args: [{ sampleId: 'sample', dossier: { op }, attachmentKey }, ...(key === undefined ? [] : [key])],
    }, ctx, workspace, 'test-key', secret, async (url, init) => {
      assert.ok(String(url).endsWith('/senche_dossier_v1'));
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ files: { [file]: { name: '核验.jpg' } } });
    }, undefined, async ids => {
      signed.push(...ids);
      return new Map([[file, 'https://example.invalid/inspection']]);
    });
  const read = 'workflow.currentNode', write = 'workflow.executeAction';
  assert.equal((await run(read, 'save')).ok, false);
  assert.equal((await run(write, 'detail', undefined, 'k')).ok, false);
  assert.equal((await run(write, 'save', undefined, '')).ok, false);
  assert.equal(requests.length, 0);
  assert.equal((await run(read, 'detail', file + '.hidden')).ok, false);
  assert.deepEqual(signed, []);
  assert.deepEqual(await run(read, 'detail', file), { ok: true, data: { url: 'https://example.invalid/inspection' } });
  assert.deepEqual(signed, [file]);
  assert.equal((await run(write, 'save', undefined, 'k')).ok, true);
  assert.deepEqual(requests.map(row => row.request_key), [null, null, 'k']);
  assert.equal(requests[0].access_hash, hash(appId + ':' + openId));
});

test('library page signs only the projected cover and preserves its labels', async () => {
  const first = 'cloud://' + env + '.bucket/cover';
  const row = { id: 's1', cover: first, missing: 2 };
  const page = { rows: [row], page: 1, pageSize: 12, total: 1 };
  const result = await sharedMiniStage(
    { action: 'workflow.currentNode', args: [{ sampleId: '_', dossier: { op: 'list', view: 'libraryPage', page: 1 } }] },
    ctx, workspace, 'test-key', secret, async () => Response.json(page), undefined,
    async ids => {
      assert.deepEqual(ids, [first]);
      return new Map([[first, 'signed']]);
    },
  );
  assert.deepEqual(result, { ok: true, data: { ...page, rows: [{ ...row, photoUrls: { [first]: 'signed' } }] } });
});

test('one receipt call preserves the two transaction keys and reports partial completion', async () => {
  const submitScope = { id: workspace, memberId: 'operator', accountId: 'operator' };
  const receipt = { sampleId: 'tea', quantity: 2, state: 'pending', submitScope };
  const event = { action: 'inbound.receipts', args: [{ ...receipt, confirmAfter: { shelfId: 's' } }, 'receive:tea'] };
  for (const fail of [false, true]) {
    const calls: { operation: string; input: unknown; request_key: string }[] = [];
    const reply = await sharedMiniStage(event, ctx, workspace, 'service-key', secret, async (_, options) => {
      calls.push(JSON.parse(String(options?.body)));
      if (calls.length === 1) return Response.json({ id: 'batch', version: 4 });
      return fail ? Response.json({ code: 'P0001', message: 'FORBIDDEN' }, { status: 400 }) : Response.json({ id: 'batch' });
    });
    assert.equal(reply.ok, true);
    assert.equal((reply.data as { stocked: boolean }).stocked, !fail);
    assert.deepEqual(calls.map(c => [c.operation, c.request_key, c.input]), [
      ['inbound.receipts', 'receive:tea', receipt],
      ['inbound.confirm', 'receive:tea:confirm', { receiptBatchId: 'batch', version: 4, shelfId: 's', submitScope }],
    ]);
  }
});
