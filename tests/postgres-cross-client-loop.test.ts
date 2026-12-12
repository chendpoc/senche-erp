import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createPool, transaction } from '../packages/database/src/database.ts';
import { basicExcelContext, basicExcelSpec } from '../packages/database/src/basic-excel-import.ts';
import { buildWorkbook } from '../packages/database/src/excel-workbook.ts';
import { sharedMiniStage } from '../packages/database/src/shared-mini-stage.ts';
import { sharedRpc } from '../packages/database/src/shared-rpc.ts';
import { handleBusinessRequest } from '../packages/database/src/bff.ts';
import { createGateway, provisionGatewayAdmin } from '../packages/database/src/gateway.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { invitationAdmin, nativeIdentityDigest } from '../packages/database/src/native-auth.ts';
import { sharedNativeAuth, sharedInvitationAdmin } from '../packages/database/src/shared-native-auth.ts';
import { phoneNumberFields } from '../packages/database/src/auth.ts';
import { sharedCreate } from '../packages/database/src/shared-create.ts';
import { sharedWebSession } from '../packages/database/src/shared-web-session.ts';
import { sharedWebSnapshot } from '../packages/database/src/shared-web-snapshot.ts';
import { writeFingerprint } from '../packages/database/src/stage-write.ts';
import { sharedMigration } from './helpers/shared-migration.ts';
import { testWorkspaceId as workspace } from '../scripts/fixtures/workspace.ts';

const { createHandler, APP_ID, WORKSPACE_ID } = createRequire(import.meta.url)('../cloudfunctions/sencheWarehouse/handler.js');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const rpc = {
  senche_material_v1: ['workspace', 'access_hash', 'client', 'operation', 'input', 'request_key', 'fingerprint'],
  senche_native_material_v1: ['workspace', 'app_id', 'identity_hash', 'operation', 'input', 'request_key', 'fingerprint'],
  senche_native_auth_v1: ['workspace', 'operation', 'app_id', 'identity_hash', 'union_hash', 'code_digest'],
  senche_invitation_admin_v1: ['workspace', 'access_hash', 'operation', 'input'],
  senche_web_session_v1: ['workspace', 'operation', 'presented_hash', 'identity_hash', 'new_access_hash', 'new_refresh_hash'],
  senche_mp_create_v1: ['workspace', 'identity_hash', 'access_hash', 'request_id', 'operation', 'definition_id', 'expected', 'change'],
  senche_web_snapshot_v1: ['workspace', 'access_hash'],
  senche_web_logout_v1: ['workspace', 'presented_hash'],
} as const;

test('native admission, cross-client warehouse operations, and immediate revocation', { skip: !process.env.PG_TEST_URL }, async () => {
  const url = new URL(process.env.PG_TEST_URL!);
  const db = 'client_loop_' + randomUUID().replaceAll('-', '');
  const ctl = createPool({ DATABASE_URL: url.href });
  await ctl.query('CREATE DATABASE ' + db);
  url.pathname = '/' + db;
  const pool = createPool({ DATABASE_URL: url.href });
  const config = { workspace, appid: APP_ID, apiKey: 'fixture-service-key', phoneSecret: randomBytes(32).toString('hex') };
  const request: typeof fetch = async (url, options) => {
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer ' + config.apiKey);
    const name = String(url).split('/').at(-1) as keyof typeof rpc;
    assert.ok(Object.hasOwn(rpc, name));
    const params = JSON.parse(String(options?.body));
    assert.deepEqual(Object.keys(params).sort(), [...rpc[name]].sort());
    const keys: readonly string[] = rpc[name];
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query('SET LOCAL ROLE service_role');
      const placeholders = keys.map((_, index) => '$' + (index + 1)).join(',');
      const result = await connection.query('SELECT public.' + name + '(' + placeholders + ') AS result', keys.map(key => params[key]));
      await connection.query('COMMIT');
      return Response.json(result.rows[0].result);
    } catch (error) {
      await connection.query('ROLLBACK');
      const cause = error as { code: string; message: string };
      if (cause.code !== 'P0001') throw error;
      return Response.json({ code: cause.code, message: cause.message }, { status: 400 });
    } finally {
      connection.release();
    }
  };
  try {
    await migrate(pool);
    for (const role of ['anon', 'authenticated', 'service_role'])
      if (!(await pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount)
        await pool.query('CREATE ROLE ' + role);
    for (const name of ['101_mp_auth_rpc', '102_mp_warehouse_read', '103_web_session', '105_mp_create', '106_web_snapshot'])
      await pool.query(await sharedMigration(name));
    await pool.query(await sharedMigration('115_material_gateway.sql'));
    await pool.query(await sharedMigration('115_workspace_authority.sql'));
    await pool.query(await sharedMigration('116_native_invitations.sql'));
    await pool.query(await sharedMigration('120_excel_preview_actor.sql'));

    const admin = 'trusted-cross-client-admin';
    const buyer = 'trusted-cross-client-buyer';
    const { phoneHmac, phoneMasked } = phoneNumberFields('13800000001', config.phoneSecret);
    await provisionGatewayAdmin(pool, { identityDigest: hash(admin), phoneHmac, maskedPhone: phoneMasked }, workspace);
    const adminInvite = await transaction(pool, async tx => {
      await tx.query("INSERT INTO sys_user(id,name,dept_id,status) VALUES('web-admin','Web Admin','root','active'),('buyer-user','Buyer','root','active')");
      await tx.query("INSERT INTO sys_user_role(id,user_id,role_id) VALUES('web-admin-role','web-admin','super_admin'),('buyer-role','buyer-user','external_buyer')");
      return invitationAdmin(tx, { userId: 'system-bootstrap', clientScope: 'web' }, 'create', { user_id: 'web-admin' }, workspace);
    });
    const adminNative = await sharedNativeAuth('auth.inviteRedeem', [adminInvite.code], { client: 'miniprogram', appId: APP_ID, openId: admin }, workspace, config.apiKey, request);
    assert.ok(adminNative.ok, adminNative.code);
    const webCode = await sharedNativeAuth('issueWebLogin', [], { client: 'miniprogram', appId: APP_ID, openId: admin }, workspace, config.apiKey, request);
    assert.ok(webCode.ok, webCode.code);
    const webLogin = await sharedWebSession('webLogin', { client: 'web', accessToken: webCode.data!.token }, workspace, config.apiKey, request);
    assert.ok(webLogin.ok, webLogin.code);
    const web = { client: 'web' as const, accessToken: webLogin.data!.access_token, phoneSecret: config.phoneSecret };

    const invite = await sharedInvitationAdmin('create', { user_id: 'buyer-user' }, web.accessToken, workspace, config.apiKey, request);
    assert.ok(invite.ok, invite.code);
    const login = await sharedNativeAuth('auth.inviteRedeem', [invite.data!.code], { client: 'miniprogram', appId: APP_ID, openId: buyer }, workspace, config.apiKey, request);
    assert.ok(login.ok, login.code);
    const scope = { id: WORKSPACE_ID, memberId: login.data!.user.id, accountId: nativeIdentityDigest(APP_ID, buyer) };
    const fields = {
      name: '跨端验收杯', category: ['家居生活', '杯壶器皿'], spec: '350 mL', quantity: 2,
      supplier: '厂家', carrier: '顺丰速运', trackingNo: 'MP-WEB-001', images: [],
    };
    const handler = createHandler({
      read: assert.fail,
      commit: assert.fail,
      warehousePayloadLimit: Infinity,
      env: { SENCHE_WAREHOUSE_SIGNING_KEY: randomBytes(32).toString('hex') },
    });
    const save = (requestId: string) => {
      const event = { action: 'saveSample', args: [fields, '', requestId, { intent: 'createNew', scope }] };
      return sharedCreate(event, { client: 'miniprogram', appId: APP_ID, openId: buyer }, workspace, config.apiKey,
        (read, commit) => handler(event, { APPID: APP_ID, OPENID: buyer, ENV: 'fixture' }, undefined, undefined, { read, commit }), request);
    };
    const requestId = 'cross-client-create-001';
    const created = await save(requestId);
    assert.ok(created.ok, created.code);
    const snapshot = await sharedWebSnapshot([], web, workspace, config.apiKey, request);
    assert.ok(snapshot.ok, snapshot.code);
    assert.ok(snapshot.data.samples.some((sample: { id: string; name: string }) => sample.id === created.data.id && sample.name === fields.name));
    // Generate the Web workbook, then preview and commit it as the same ERP user in WeChat.
    const context = await sharedRpc('senche_material_v1', {
      workspace, access_hash: hash(web.accessToken), client: 'web',
      operation: 'excel.templateContext', input: { sampleIds: [created.data.id] },
      request_key: null, fingerprint: null,
    }, config.apiKey, request);
    assert.ok(context.ok, context.ok ? undefined : context.code);
    const workbookContext = basicExcelContext.parse(context.body);
    assert.equal(workbookContext.rows.length, 1);
    const excel = createRequire(new URL('../packages/database/package.json', import.meta.url))('exceljs');
    const workbook = new excel.Workbook();
    await workbook.xlsx.load(await buildWorkbook(
      basicExcelSpec(workspace, 'web-admin', workbookContext), workbookContext.rows, config.phoneSecret,
    ));
    const worksheet = workbook.worksheets[0];
    assert.match(String(worksheet.getCell('B1').value), /^产品名称/);
    worksheet.getCell('B2').value = '小程序台账更新';
    const input = { contentBase64: Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64') };
    const uploaded: string[] = [];
    const files = {
      workspaceId: workspace, secret: config.phoneSecret,
      async upload(path: string, bytes: Buffer) {
        assert.ok(bytes.length > 0);
        uploaded.push(path);
        return 'cloud://isolated/' + path;
      },
      async url(fileId: string) {
        assert.match(fileId, /^cloud:\/\/isolated\/excel\//);
        return 'https://storage.invalid/short-lived-receipt';
      },
    };
    const mini = { client: 'miniprogram' as const, appId: APP_ID, openId: admin };
    const wrongActor = await sharedRpc('senche_native_material_v1', {
      workspace, app_id: APP_ID, identity_hash: nativeIdentityDigest(APP_ID, admin),
      operation: 'excel.templateContext', input: { sampleIds: [created.data.id], expectedActor: 'buyer-user' },
      request_key: null, fingerprint: null,
    }, config.apiKey, request);
    assert.equal(wrongActor.ok, false);
    assert.equal(wrongActor.code, 'SESSION_REVOKED');
    const otherUser = { ...mini, openId: buyer };
    const previewCommand = { action: 'excel.previewImport', args: [input, 'mini-xlsx-preview'] };
    const preview = await sharedMiniStage(previewCommand, mini, workspace, config.apiKey, config.phoneSecret, request, files);
    assert.ok(preview.ok, preview.ok ? undefined : JSON.stringify(preview));
    const previewData = preview.data as { jobId: string; passed: number; receiptUrl: string };
    assert.equal(previewData.passed, 1);
    assert.equal(previewData.receiptUrl, 'https://storage.invalid/short-lived-receipt');
    assert.equal(uploaded.length, 1);
    const direct = await handleBusinessRequest(createGateway(() => pool, workspace), previewCommand, {
      ...mini, workspace, excelFiles: files, phoneSecret: config.phoneSecret,
    }, assert.fail);
    assert.ok(direct.ok, JSON.stringify(direct));
    assert.equal((direct.data as { jobId: string }).jobId, previewData.jobId);
    const commitCommand = { action: 'excel.commitImport', args: [{ jobId: previewData.jobId, commitMode: 'atomic' }, 'mini-xlsx-commit'] };
    const deniedCommit = await sharedMiniStage(commitCommand, otherUser, workspace, config.apiKey, config.phoneSecret, request);
    assert.equal(deniedCommit.ok, false);
    assert.ok(['FORBIDDEN', 'NOT_FOUND'].includes(deniedCommit.code));
    const committed = await sharedMiniStage(commitCommand, mini, workspace, config.apiKey, config.phoneSecret, request);
    assert.ok(committed.ok, committed.ok ? undefined : JSON.stringify(committed));
    assert.deepEqual(await sharedMiniStage(commitCommand, mini, workspace, config.apiKey, config.phoneSecret, request), committed);
    const updated = await sharedWebSnapshot([], web, workspace, config.apiKey, request);
    assert.ok(updated.ok, updated.code);
    assert.ok(updated.data.samples.some((sample: { id: string; name: string }) => sample.id === created.data.id && sample.name === '小程序台账更新'));

    const sampleId = created.data.id;
    const shelfId = 'cross-client-shelf';
    await pool.query("INSERT INTO senche.biz_shelf(id,code,name,warehouse_id) VALUES($1,'CROSS-1','跨端验收货位',$2)", [shelfId, workspace]);
    await pool.query("UPDATE senche.biz_category SET code_prefix='CROSS' WHERE id=(SELECT category_id FROM senche.biz_sample WHERE id=$1)", [sampleId]);
    const receipt = await sharedMiniStage(
      { action: 'inbound.receipts', args: [{ sampleId, quantity: 2 }, 'mini-receive'] },
      mini, workspace, config.apiKey, config.phoneSecret, request,
    );
    assert.ok(receipt.ok, JSON.stringify(receipt));
    const batch = receipt.data as { receiptBatchId: string; state: string; version: number };
    assert.equal(batch.state, 'pending');
    const confirm = { receiptBatchId: batch.receiptBatchId, shelfId, version: batch.version };
    const denied = await sharedMiniStage(
      { action: 'inbound.confirm', args: [confirm, 'buyer-confirm'] },
      otherUser, workspace, config.apiKey, config.phoneSecret, request,
    );
    assert.equal(denied.code, 'FORBIDDEN');
    const webConfirm = (key: string) => sharedRpc('senche_material_v1', {
      workspace, access_hash: hash(web.accessToken), client: 'web', operation: 'inbound.confirm',
      input: confirm, request_key: key, fingerprint: writeFingerprint(confirm, config.phoneSecret),
    }, config.apiKey, request);
    const confirmed = await webConfirm('web-confirm');
    assert.ok(confirmed.ok, JSON.stringify(confirmed));
    assert.equal((confirmed.body as { state: string }).state, 'confirmed');
    assert.deepEqual(await webConfirm('web-confirm'), confirmed);
    assert.equal((await webConfirm('web-confirm-stale')).code, 'CONFLICT_VERSION_MISMATCH');
    const found = await sharedMiniStage(
      { action: 'operations.result', args: [{ key: 'web-confirm' }] },
      mini, workspace, config.apiKey, config.phoneSecret, request,
    );
    assert.ok(found.ok, JSON.stringify(found));
    assert.deepEqual((found.data as { result: unknown }).result, confirmed.body);
    const batches = await sharedMiniStage(
      { action: 'inbound.batches', args: [{ sampleId }] },
      mini, workspace, config.apiKey, config.phoneSecret, request,
    );
    assert.ok(batches.ok, JSON.stringify(batches));
    assert.deepEqual((batches.data as { rows: object[] }).rows.map(row => {
      const { id, state, version } = row as { id: string; state: string; version: number };
      return { id, state, version };
    }), [{ id: batch.receiptBatchId, state: 'confirmed', version: batch.version + 1 }]);
    const { rows: [counts] } = await pool.query(`SELECT
      (SELECT count(*)::int FROM senche.biz_sample_unit WHERE receipt_batch_id=$1 AND shelf_id=$2 AND status='stored') AS units,
      (SELECT count(*)::int FROM senche.sys_audit_log WHERE object_id=$1 AND action='inbound.confirm' AND actor_id='web-admin') AS audits`,
    [batch.receiptBatchId, shelfId]);
    assert.deepEqual(counts, { units: 2, audits: 1 });

    const webRead = (operation: string, input: Record<string, unknown>) => sharedRpc('senche_material_v1', {
      workspace, access_hash: hash(web.accessToken), client: 'web', operation,
      input, request_key: null, fingerprint: null,
    }, config.apiKey, request);
    const { rows: [sampleLabel] } = await pool.query('SELECT qr_code FROM senche.biz_sample WHERE id=$1', [sampleId]);
    assert.match(sampleLabel.qr_code, /^SENCHE:SQ1:[0-9a-f]{32}$/);
    const scan = { code: sampleLabel.qr_code };
    const webScan = await webRead('qrcode.resolve', scan);
    const miniScan = await sharedMiniStage(
      { action: 'qrcode.resolve', args: [scan] }, mini, workspace, config.apiKey, config.phoneSecret, request,
    );
    assert.ok(webScan.ok, JSON.stringify(webScan));
    assert.ok(miniScan.ok, JSON.stringify(miniScan));
    assert.deepEqual(miniScan.data, webScan.body);
    const resolved = webScan.body as { available: boolean; kind: string; sample: { id: string } };
    assert.equal(resolved.available, true);
    assert.equal(resolved.kind, 'sample');
    assert.equal(resolved.sample.id, sampleId);
    const buyerScan = () => sharedMiniStage(
      { action: 'qrcode.resolve', args: [scan] }, otherUser, workspace, config.apiKey, config.phoneSecret, request,
    );
    assert.ok((await buyerScan()).ok, 'the submitting buyer can resolve their sample while admitted');

    const auditFilter = { objectId: batch.receiptBatchId, action: 'inbound.confirm' };
    const audit = await webRead('audit.list', auditFilter);
    assert.ok(audit.ok, JSON.stringify(audit));
    const auditRows = (audit.body as { rows: { actorId: string; objectId: string; action: string }[] }).rows;
    assert.deepEqual(auditRows.map(({ actorId, objectId, action }) => ({ actorId, objectId, action })), [
      { actorId: 'web-admin', ...auditFilter },
    ]);
    const miniAudit = await sharedMiniStage(
      { action: 'audit.list', args: [auditFilter] }, mini, workspace, config.apiKey, config.phoneSecret, request,
    );
    assert.equal(miniAudit.code, 'FORBIDDEN');

    const logout = await sharedWebSession('webLogout', web, workspace, config.apiKey, request);
    assert.ok(logout.ok, logout.code);
    assert.equal((await sharedWebSnapshot([], web, workspace, config.apiKey, request)).code, 'UNAUTHORIZED');
    assert.equal((await webRead('qrcode.resolve', scan)).code, 'SESSION_REVOKED');

    const current = await pool.query("SELECT version FROM senche.sys_user WHERE id='buyer-user'");
    const unbound = await sharedInvitationAdmin('unbind', { user_id: 'buyer-user', version: current.rows[0].version }, webLogin.data!.access_token, workspace, config.apiKey, request);
    assert.equal(unbound.code, 'SESSION_REVOKED');
    const facts = async () => (await pool.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM senche.biz_sample s) samples,
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM senche.wf_instance i) instances,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM senche.wf_task t) tasks,
      (SELECT jsonb_agg(to_jsonb(f) ORDER BY path,entry) FROM senche.gateway_warehouse_fragment f) fragments,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM senche.sys_audit_log l) audit`)).rows[0];
    await transaction(pool, tx => invitationAdmin(tx, { userId: 'system-bootstrap', clientScope: 'web' }, 'unbind', { user_id: 'buyer-user', version: current.rows[0].version }, workspace));
    assert.equal((await buyerScan()).code, 'INVITE_REQUIRED');
    const before = await facts();
    assert.equal(before.samples.length, 1);
    assert.equal(before.instances.length, 1);
    assert.equal(before.tasks.length, 1);
    for (const id of [requestId, 'cross-client-create-002']) {
      const denied = await save(id);
      assert.equal(denied.status, 401);
      assert.equal(denied.code, 'INVITE_REQUIRED');
    }
    assert.deepEqual(await facts(), before);
  } finally {
    await pool.end();
    await ctl.query('DROP DATABASE ' + db);
    await ctl.end();
  }
});
