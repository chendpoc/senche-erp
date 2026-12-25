import { attach as attachWorkflowFile } from '../packages/database/src/flow-runtime/attachments.ts';
import { dispatchFlowRuntime, executeFlowAction, startFlowInstance } from '../packages/database/src/flow-runtime.ts';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createPool, transaction } from '../packages/database/src/database.ts';
import { sharedMiniStage } from '../packages/database/src/shared-mini-stage.ts';
import { sharedNativePhoto } from '../packages/database/src/shared-native-photo.ts';
import { targetEnvironment } from '../packages/database/src/shared-rpc.ts';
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
  senche_selection_v1: ['workspace','access_hash','client','app_id','sid','body','request_key','stamp','change'],
  senche_member_admin_v1: ['workspace','access_hash','operation','input'],
  senche_member_join_v1: ['workspace','input'],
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
    for (const name of ['117_native_storage', '118_invitation_binding', '119_upload_attempts'])
      await pool.query(await sharedMigration(name));
    await pool.query(`
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS text LANGUAGE sql AS $$ SELECT current_setting('request.jwt.claim.sub', true) $$;
      CREATE SCHEMA storage;
      CREATE TABLE storage.objects (bucket_id text, name text, owner_id text);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA auth, storage TO authenticated;
      GRANT SELECT, INSERT ON storage.objects TO authenticated;
    `);
    await pool.query(await sharedMigration('120_native_excel_import.sql'));
    await pool.query(await sharedMigration('121_native_sample_photos.sql'));
    await pool.query(await sharedMigration('124_private_staging.sql'));
    await pool.query(await sharedMigration('125_office_uploads.sql'));

    await pool.query(await sharedMigration('126_form_downloads.sql'));
    await pool.query(await sharedMigration('127_attachment_names.sql'));
    const admin = 'trusted-cross-client-admin';
    const buyer = 'trusted-cross-client-buyer';
    const incoming = (owner: string) => `excel/${workspace}/incoming/${owner}/1770000000000-${randomUUID()}.xlsx`;
    const tryUpload = async (bucket: string, path: string, owner: string, identity = admin) => {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        await connection.query('SET LOCAL ROLE authenticated');
        await connection.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [identity]);
        await connection.query('INSERT INTO storage.objects VALUES ($1, $2, $3) RETURNING name', [bucket, path, owner]);
        const { rows } = await connection.query('SELECT * FROM storage.objects');
        assert.equal(rows.length, 1);
        await connection.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [buyer]);
        assert.equal((await connection.query('SELECT * FROM storage.objects')).rowCount, 0);
      } finally {
        await connection.query('ROLLBACK');
        connection.release();
      }
    };
    const stagedPhoto = (owner: string, folder = 'new') => `photos/${workspace}/incoming/${owner}/${folder}/1770000000000-${randomUUID()}-${'a'.repeat(64)}.upload`;
    await assert.rejects(tryUpload('senche-erp', incoming(admin), admin), { code: '42501' });
    await assert.rejects(tryUpload('senche-erp', stagedPhoto(admin), admin), { code: '42501' });
    const { phoneHmac, phoneMasked } = phoneNumberFields('13800000001', config.phoneSecret);
    await provisionGatewayAdmin(pool, { identityDigest: hash(admin), phoneHmac, maskedPhone: phoneMasked }, workspace);
    const adminInvite = await transaction(pool, async tx => {
      await tx.query("INSERT INTO sys_user(id,name,dept_id,status) VALUES('web-admin','Web Admin','root','active'),('buyer-user','Buyer','root','active')");
      await tx.query("INSERT INTO sys_user_role(id,user_id,role_id) VALUES('web-admin-role','web-admin','super_admin'),('buyer-role','buyer-user','external_buyer')");
      return invitationAdmin(tx, { userId: 'system-bootstrap', clientScope: 'web' }, 'create', { user_id: 'web-admin' }, workspace);
    });
    const adminNative = await sharedNativeAuth('auth.inviteRedeem', [adminInvite.code], { client: 'miniprogram', appId: APP_ID, openId: admin }, workspace, config.apiKey, request);
    assert.ok(adminNative.ok, adminNative.code);
    await assert.rejects(tryUpload('senche-demo', stagedPhoto(admin), admin), { code: '42501' });
    await assert.rejects(tryUpload('senche-erp', 'material/' + workspace + '/test', admin), { code: '42501' });
    await tryUpload('senche-erp', incoming(admin), admin);
    await tryUpload('senche-erp', stagedPhoto(admin), admin);
    await assert.rejects(tryUpload('senche-erp', incoming(buyer), admin), { code: '42501' });
    await assert.rejects(tryUpload('senche-erp', incoming(admin), buyer), { code: '42501' });
    await assert.rejects(tryUpload('other-bucket', incoming(admin), admin), { code: '42501' });
    const wrongExcelActor = await sharedRpc('senche_native_material_v1', {
      workspace, app_id: APP_ID, identity_hash: nativeIdentityDigest(APP_ID, admin),
      operation: 'excel.templateContext', input: { sampleIds: [], expectedActor: 'buyer-user' },
      request_key: null, fingerprint: null,
    }, config.apiKey, request);
    assert.equal(wrongExcelActor.ok, false);
    assert.equal(!wrongExcelActor.ok && wrongExcelActor.code, 'SESSION_REVOKED');
    const webCode = await sharedNativeAuth('issueWebLogin', [], { client: 'miniprogram', appId: APP_ID, openId: admin }, workspace, config.apiKey, request);
    assert.ok(webCode.ok, webCode.code);
    const webLogin = await sharedWebSession('webLogin', { client: 'web', accessToken: webCode.data!.token }, workspace, config.apiKey, request);
    assert.ok(webLogin.ok, webLogin.code);
    const web = { client: 'web' as const, accessToken: webLogin.data!.access_token, phoneSecret: config.phoneSecret };

    const shortCode = 'ABCDEFGH2345';
    const group = await sharedRpc('senche_member_admin_v1', {workspace, access_hash:hash(web.accessToken),
      operation:'create', input:{dept_id:'root',roles:['internal_buyer'],maxUses:1,minutes:10,digest:hash(shortCode)}}, config.apiKey,request);
    assert.ok(group.ok);
    const context={client:'miniprogram' as const,appId:APP_ID,openId:'trusted-new-group-member'};
    const joined=await sharedNativeAuth('auth.inviteRedeem',[shortCode.toLowerCase()],context,workspace,config.apiKey,request);
    assert.ok(joined.ok,joined.code);
    const resumed=await sharedNativeAuth('auth.mpSession',[],context,workspace,config.apiKey,request);
    assert.equal(resumed.data?.user.id,joined.data?.user.id);
    assert.deepEqual(resumed.data?.roleIds,['internal_buyer']);
    const exhausted=await sharedNativeAuth('auth.inviteRedeem',[shortCode],{...context,openId:'trusted-next-group-member'},workspace,config.apiKey,request);
    assert.equal(exhausted.code,'INVITE_EXHAUSTED');

    const invite = await sharedInvitationAdmin('create', { user_id: 'buyer-user' }, web.accessToken, workspace, config.apiKey, request);
    assert.ok(invite.ok, invite.code);
    const login = await sharedNativeAuth('auth.inviteRedeem', [invite.data!.code], { client: 'miniprogram', appId: APP_ID, openId: buyer }, workspace, config.apiKey, request);
    assert.ok(login.ok, login.code);
    const scope = { id: WORKSPACE_ID, memberId: login.data!.user.id, accountId: nativeIdentityDigest(APP_ID, buyer) };
    const mini = { client: 'miniprogram' as const, appId: APP_ID, openId: admin };
    const otherUser = { ...mini, openId: buyer };
    const cloudFiles = new Map<string, Buffer>();
    const filePrefix = `cloud://${targetEnvironment}.physical/senche-erp/`;
    const storage = {
      bucket: 'senche-erp', physicalBucket: 'physical', secret: config.phoneSecret,
      async download(fileId: string) { const file = cloudFiles.get(fileId); assert.ok(file); return file; },
      async upload(path: string, bytes: Buffer) {
        assert.match(path, /^senche-erp\/material\//);
        const fileId = filePrefix + path.slice('senche-erp/'.length);
        cloudFiles.set(fileId, bytes);
        return fileId;
      },
    };
    const buyerScope = { id: workspace, memberId: 'buyer-user', accountId: 'buyer-user' };
    const adminScope = { id: workspace, memberId: 'web-admin', accountId: 'web-admin' };
    const photo = (identity: typeof mini, action: string, args: unknown[]) =>
      sharedNativePhoto({ action, args }, identity, workspace, config.apiKey, config.phoneSecret, storage, request);
    const attach = async (identity: typeof mini, currentScope: typeof buyerScope, submission: string, sample: string, content: string, name?: string) => {
      const grant = await photo(identity, 'reserveSamplePhoto', [submission, sample, currentScope]);
      assert.ok(grant.ok && 'cloudPath' in grant.data, JSON.stringify(grant));
      cloudFiles.set(grant.data.fileId, Buffer.from(content, 'hex'));
      const finalized = await photo(identity, 'finalizeSamplePhoto', [submission, sample, currentScope, grant.data.fileId, ...(name ? [name] : [])]);
      assert.ok(finalized.ok, JSON.stringify(finalized));
      assert.deepEqual(await photo(identity, 'finalizeSamplePhoto', [submission, sample, currentScope, grant.data.fileId, ...(name ? [name] : [])]), finalized);
      return finalized.data.fileId;
    };
    const requestId = 'cross-client-create-001';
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
    const created = await save(requestId);
    assert.ok(created.ok, created.code);
    const snapshot = await sharedWebSnapshot([], web, workspace, config.apiKey, request);
    assert.ok(snapshot.ok, snapshot.code);
    assert.ok(snapshot.data.samples.some((sample: { id: string; name: string }) => sample.id === created.data.id && sample.name === fields.name));
    const gateway = createGateway(() => pool, workspace);
    for (const action of ['excel.previewImport', 'excel.commitImport']) {
      const unavailable = await handleBusinessRequest(gateway, { action, args: [{}] }, mini, assert.fail);
      assert.equal(unavailable.code, 'ACTION');
    }
    const legacySampleId = created.data.id;
    await pool.query(`INSERT INTO senche.biz_sample(id,code,name,status,owner_id,review_status)
      VALUES ('selection','selection','专项联调','N4_CONFIRM_MEETING','web-admin','approved');
      INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
      VALUES ('meeting','selection','standard-sample-v21/1','active','{"activeNodes":["N4_CONFIRM_MEETING"],"completedNodes":["N1_SUBMIT","N2_WAREHOUSE_IN","N3_SAMPLE_AUDIT","N4_PRE_PRICING"]}',true,'N4_CONFIRM_MEETING');
      INSERT INTO senche.wf_task(id,instance_id,node_id,assignee_role_id,status)
      VALUES ('confirm','meeting','N4_CONFIRM_MEETING','warehouse_manager','active');
      UPDATE senche.sys_user_role SET role_id='warehouse_manager' WHERE id='web-admin-role'`);
    const readMeeting = () => sharedMiniStage({ action: 'workflow.currentNode', args: [{ sampleId: 'selection' }] },
      mini, workspace, config.apiKey, config.phoneSecret, request);
    const view = await readMeeting();
    assert.ok(view.ok, JSON.stringify(view));
    const { nodeKey, expectedVersion } = view.data as {nodeKey: string; expectedVersion: number};
    assert.equal(nodeKey, 'N4_CONFIRM_MEETING');
    const submit = () => sharedMiniStage({ action: 'workflow.executeAction', args: [{
      sampleId: 'selection', nodeKey, expectedVersion, actionType: 'submit', payload: {},
    }, 'native-meeting'] }, mini, workspace, config.apiKey, config.phoneSecret, request);
    const first = await submit();
    assert.ok(first.ok, JSON.stringify(first));
    assert.deepEqual(await submit(), first);
    const webResult = await sharedRpc('senche_selection_v1', {
      workspace, access_hash: hash(web.accessToken), client: 'web', app_id: null, sid: 'selection',
      body: null, request_key: null, stamp: null, change: null,
    }, config.apiKey, request);
    assert.ok(webResult.ok, JSON.stringify(webResult));
    assert.equal((webResult.body as {snapshot: {history: object[]}}).snapshot.history.length, 1);
    assert.equal((first.data as {nodeKey: string}).nodeKey, 'N5_PRODUCT_MEETING');
    await pool.query("UPDATE senche.sys_user_role SET role_id='super_admin' WHERE id='web-admin-role'");
    const firstPhoto = await attach(otherUser, buyerScope, 'native-photo-create-1', '', '89504e470d0a1a0a123456');
    const photoSupplier = 'native-photo-supplier';
    await pool.query('INSERT INTO senche.biz_supplier(id,name) VALUES($1,$2)', [photoSupplier, '原生照片测试供应商']);
    const { rows: [catalog] } = await pool.query('SELECT category_id FROM senche.biz_sample WHERE id=$1', [legacySampleId]);
    // Reproduce creation before migration 073 for this V1 in-flight fixture only.
    await pool.query(`ALTER FUNCTION senche.stage_samples_legacy_v1(text,text,jsonb) RENAME TO stage_create_v21;
      ALTER FUNCTION senche.stage_samples_before_selection(text,text,jsonb) RENAME TO stage_samples_legacy_v1`);
    const newSample = await sharedMiniStage({ action: 'samples.create', args: [{
      name: '原生照片验收', categoryId: catalog.category_id, supplierId: photoSupplier, deliveryMode: 'onsite',
      material: { quantity: 2, notes: '500 ml', productImages: [firstPhoto], photoKinds: ['样品实拍'] },
    }, 'native-photo-create-1'] }, otherUser, workspace, config.apiKey, config.phoneSecret, request);
    await pool.query(`ALTER FUNCTION senche.stage_samples_legacy_v1(text,text,jsonb) RENAME TO stage_samples_before_selection;
      ALTER FUNCTION senche.stage_create_v21(text,text,jsonb) RENAME TO stage_samples_legacy_v1`);
    assert.ok(newSample.ok, JSON.stringify(newSample));
    const { id: photoSampleId, version: photoSampleVersion } = newSample.data as { id: string; version: number };
    assert.deepEqual((await pool.query("SELECT extra_data->'photo_kinds' AS kinds FROM senche.biz_sample WHERE id=$1", [photoSampleId])).rows[0].kinds, ['样品实拍']);
    await tryUpload('senche-erp', stagedPhoto(admin, 'sample-' + photoSampleId), admin);
    await assert.rejects(tryUpload('senche-erp', stagedPhoto(buyer, 'sample-' + photoSampleId), buyer, buyer), { code: '42501' });
    const buyerEdit = await photo(otherUser, 'reserveSamplePhoto', ['native-photo-update-1', photoSampleId, buyerScope]);
    assert.equal(!buyerEdit.ok && buyerEdit.code, 'FORBIDDEN');
    const secondPhoto = await attach(mini, adminScope, 'native-photo-update-1', photoSampleId, 'ffd8ff123456', '样品.正面.JPEG');
    const workbook = new (createRequire(new URL('../packages/database/package.json', import.meta.url))('exceljs').Workbook)();
    workbook.addWorksheet('验收').addRow(['测试']);
    const document = await attach(mini, adminScope, 'native-document-update-1', photoSampleId, Buffer.from(await workbook.xlsx.writeBuffer()).toString('hex'), '验收.xlsx');
    const opened = await sharedMiniStage({ action: 'uploads.download', args: [{ object_key: document }] },
      mini, workspace, config.apiKey, config.phoneSecret, request, undefined,
      async keys => new Map(keys.map(key => [key, 'https://fixture.invalid/office'])));
    assert.ok(opened.ok, JSON.stringify(opened));
    assert.equal((opened.data as { original_name: string }).original_name, '验收.xlsx');

    assert.equal((opened.data as { mime: string }).mime, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const report = await attach(mini, adminScope, 'native-report-update-1', photoSampleId, '89504e470d0a1a0a654321', '报告.png');
    const documents = [{ name: '验收.xlsx', fileId: document }, { name: '报告.png', fileId: report, kind: '检测报告' }];
    const invalidKinds = await sharedMiniStage({ action: 'samples.update', args: [{
      id: photoSampleId, version: photoSampleVersion, productImages: [firstPhoto], photoKinds: [],
    }, 'native-photo-invalid-1'] }, mini, workspace, config.apiKey, config.phoneSecret, request);
    assert.equal(!invalidKinds.ok && invalidKinds.code, 'INVALID_ARGUMENT');
    const edited = await sharedMiniStage({ action: 'samples.update', args: [{
      id: photoSampleId, version: photoSampleVersion, productImages: [firstPhoto, secondPhoto], photoKinds: ['样品实拍', '标签'], documents,
    }, 'native-photo-update-1'] }, mini, workspace, config.apiKey, config.phoneSecret, request);
    assert.ok(edited.ok, JSON.stringify(edited));
    const { rows: linkedPhotos } = await pool.query('SELECT file_id,mime,status FROM senche.biz_material_upload WHERE sample_id=$1 ORDER BY mime,file_id', [photoSampleId]);
    assert.deepEqual(linkedPhotos.sort((a, b) => a.file_id.localeCompare(b.file_id)), [
      { file_id: document, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', status: 'ready' },
      { file_id: secondPhoto, mime: 'image/jpeg', status: 'ready' },
      { file_id: firstPhoto, mime: 'image/png', status: 'ready' },
      { file_id: report, mime: 'image/png', status: 'ready' },
    ].sort((a, b) => a.file_id.localeCompare(b.file_id)));
    const detailWithPhotos = await sharedMiniStage({ action: 'samples.detail', args: [{ id: photoSampleId }] },
      mini, workspace, config.apiKey, config.phoneSecret, request, undefined,
      async fileIds => new Map(fileIds.map(id => [id, 'https://fixtures.invalid/' + id.split('/').at(-1)])));
    assert.ok(detailWithPhotos.ok, JSON.stringify(detailWithPhotos));
    assert.deepEqual(Object.keys((detailWithPhotos.data as { photoUrls: object }).photoUrls), [firstPhoto, secondPhoto, document, report]);
    assert.deepEqual((detailWithPhotos.data as { material: { documents: unknown } }).material.documents, documents);
    assert.deepEqual((detailWithPhotos.data as { material: { photoKinds: string[] } }).material.photoKinds, ['样品实拍', '标签']);
    const sampleId = photoSampleId;
    await pool.query(`INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES
      ('buyer-workflow','buyer-user','internal_buyer')`);
    await transaction(pool, tx => startFlowInstance(tx, { userId: 'buyer-user', clientScope: 'miniprogram' },
      { sampleId, definitionId: 'standard-sample-v1' }));
    const shelfId = 'cross-client-shelf';
    await pool.query("INSERT INTO senche.biz_shelf(id,code,name,warehouse_id) VALUES($1,'CROSS-1','跨端验收货位',$2)", [shelfId, workspace]);
    const receipt = await sharedMiniStage(
      { action: 'inbound.receipts', args: [{ sampleId, quantity: 2 }, 'mini-receive'] },
      mini, workspace, config.apiKey, config.phoneSecret, request,
    );
    assert.ok(receipt.ok, JSON.stringify(receipt));
    const batch = receipt.data as { receiptBatchId: string; state: string; version: number };
    assert.equal(batch.state, 'pending');
    const inspection = await sharedMiniStage(
      { action: 'inbound.inspect', args: [{ receiptBatchId: batch.receiptBatchId, version: batch.version, outcome: 'passed' }, 'mini-inspect'] },
      mini, workspace, config.apiKey, config.phoneSecret, request);
    assert.ok(inspection.ok, JSON.stringify(inspection));
    batch.version = (inspection.data as { version: number }).version;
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
    assert.equal((await webConfirm('before-audit')).code, 'INVALID_ARGUMENT');
    // Set up the warehouse handoff after buyer material collection, then use real node commands.
    await pool.query(`INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES
      ('operator','web-admin','warehouse_operator'),('reviewer','web-admin','sample_manager')`);
    const handleNode = async (nodeKey: string, actionType: string, payload: object, actor = 'web-admin') => {
      const { rows: [sample] } = await pool.query('SELECT version FROM senche.biz_sample WHERE id=$1', [sampleId]);
      await transaction(pool, tx => executeFlowAction(tx, { userId: actor, clientScope: actor === 'buyer-user' ? 'miniprogram' : 'web' },
        { sampleId, nodeKey, actionType, payload, expectedVersion: sample.version }));
    };
    const bindFile = (fieldKey: string, fileName: string, bytes: Buffer) => transaction(pool, tx =>
      attachWorkflowFile(tx, { userId: 'buyer-user', clientScope: 'miniprogram' }, {
        sampleId, nodeKey: 'N1_SUBMIT', fieldKey, fileName, contentBase64: bytes.toString('base64'),
      }, async (path, contents) => {
        const fileId = filePrefix + path;
        cloudFiles.set(fileId, contents);
        return fileId;
      }));
    const productPhoto = await bindFile('product_images', 'cup.png', cloudFiles.get(firstPhoto)!);
    const credentials = await bindFile('factory_credentials', 'credentials.pdf', Buffer.from('%PDF-1.4 synthetic'));
    await handleNode('N1_SUBMIT', 'submit', {
      name: '原生照片验收', supplier: '原生照片测试供应商', category_id: catalog.category_id,
      product_images: [productPhoto.fileId], product_parameters: '500 ml', sample_quantity: 2,
      factory_credentials: [credentials.fileId], organization_code: 'SYNTHETIC-CUP', factory_capacity: '100',
      buyer_channel: 'internal',
    }, 'buyer-user');
    await handleNode('N2_WAREHOUSE_IN', 'submit', { inbound_at: '2026-12-15' });
    const legacyReview = await transaction(pool, tx => dispatchFlowRuntime(tx,
      { userId: 'web-admin', clientScope: 'web' }, 'workflow.currentNode',
      { sampleId, nodeKey: 'N3_SAMPLE_AUDIT' }));
    assert.equal((legacyReview as { definitionId: string }).definitionId, 'standard-sample-v1');
    await handleNode('N3_SAMPLE_AUDIT', 'approve', { supplier_risk_free: 'yes', credentials_complete: 'yes' });
    const confirmed = await webConfirm('web-confirm');
    assert.ok(confirmed.ok, JSON.stringify(confirmed));
    assert.equal((confirmed.body as { state: string }).state, 'confirmed');
    const codes = await pool.query('SELECT product_code FROM senche.biz_sample WHERE id=$1 UNION ALL SELECT product_code FROM senche.biz_sample_unit WHERE sample_id=$1', [sampleId]);
    assert.equal(codes.rows.length, 3);
    assert.equal(new Set(codes.rows.map(row => row.product_code)).size, 3);
    for (const row of codes.rows) assert.match(row.product_code, /^SP-\d+$/);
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
    const webName = async (key: string) => {
      const result = await webRead('uploads.download', { object_key: key });
      assert.ok(result.ok, JSON.stringify(result));
      return (result.body as { original_name?: string }).original_name;
    };
    assert.equal(await webName(secondPhoto), '样品.正面.JPEG');
    assert.equal(await webName(document), '验收.xlsx');
    // Simulate an older upload that only kept its filename in sample metadata.
    await pool.query('UPDATE senche.biz_material_upload SET original_name=NULL WHERE object_key=$1', [document]);
    assert.equal(await webName(document), '验收.xlsx');
    const initialPreparation = await webRead('inbound.preparation.list', { sampleId });
    assert.ok(initialPreparation.ok, JSON.stringify(initialPreparation));
    assert.equal((initialPreparation.body as { status: string }).status, 'unselected');
    const select = { sampleId, action: 'select' };
    const selected = await sharedRpc('senche_material_v1', {
      workspace, access_hash: hash(web.accessToken), client: 'web', operation: 'inbound.preparation.save',
      input: select, request_key: 'select-after-receipt', fingerprint: writeFingerprint(select, config.phoneSecret),
    }, config.apiKey, request);
    assert.ok(selected.ok, JSON.stringify(selected));
    const preparation = await sharedMiniStage(
      { action: 'inbound.preparation.list', args: [{ sampleId }] }, otherUser, workspace, config.apiKey, config.phoneSecret, request,
    );
    assert.ok(preparation.ok, JSON.stringify(preparation));
    type Definition = { kind: string; formVersionId: string; fields: { field_key: string; permission: string }[] };
    const preparationState = preparation.data as { status: string; definitions: Definition[] };
    assert.equal(preparationState.status, 'preparing');
    const design = preparationState.definitions.find(form => form.kind === 'design');
    assert.ok(design);
    const values = { design_spec: '杯身磨砂', design_days: 3 };
    for (const key of Object.keys(values)) {
      assert.ok(design.fields.some(field => field.field_key === key && field.permission === 'editable'));
    }
    const savedDesign = await sharedMiniStage({ action: 'inbound.preparation.save', args: [{
      sampleId, action: 'submit', kind: 'design', revision: 0, formVersionId: design.formVersionId, values,
    }, 'buyer-design-submit'] }, otherUser, workspace, config.apiKey, config.phoneSecret, request);
    assert.ok(savedDesign.ok, JSON.stringify(savedDesign));
    const readBack = await webRead('inbound.preparation.list', { sampleId });
    assert.ok(readBack.ok, JSON.stringify(readBack));
    type Submission = { kind: string; revision: number; actorId: string; formVersionId: string; values: unknown };
    const submission = (readBack.body as { forms: Submission[] }).forms.find(form => form.kind === 'design');
    assert.ok(submission);
    assert.equal(submission.revision, 1);
    assert.equal(submission.actorId, 'buyer-user');
    assert.equal(submission.formVersionId, design.formVersionId);
    assert.deepEqual(submission.values, values);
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
    await assert.rejects(tryUpload('senche-erp', stagedPhoto(buyer), buyer, buyer), { code: '42501' });
    const before = await facts();
    assert.deepEqual(before.samples.map((sample: { id: string }) => sample.id).sort(), [legacySampleId, sampleId, 'selection'].sort());
    assert.equal(before.instances.length, 3);
    assert.equal(before.tasks.length, 7);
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
