// Operator-only: node scripts/demo-shared-bootstrap.mts [--apply] < /private/admin-phone
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkTarget, demoWorkspaceId } from './demo/postgres.mts';

const require = createRequire(import.meta.url);
const { phoneNumberFields } = require('../cloudfunctions/sencheWarehouse/membership.js');
const { categoryCatalog } = require('../cloudfunctions/sencheWarehouse/warehouse.js');
const envId = 'combined-pony-d8g6eu28363d20b29';
const id = 'system-bootstrap';
const workspace = '65bfcd63b4754c74';
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";

export function bootstrapStatement(openid: string, phone: string, secret: string, apply: boolean) {
  if (!/^[a-zA-Z0-9_-]{20,128}$/.test(openid) || !/^1[3-9]\d{9}$/.test(phone) || secret.length < 32) {
    throw Error('Invalid private bootstrap input');
  }
  const identity = createHash('sha256').update(openid).digest('hex');
  const { phoneHmac, phoneMasked } = phoneNumberFields(phone, secret);
  const categories = categoryCatalog({}) as {id: string; name: string; parentId: string}[];
  const fragments = [
    ['root','createRequests',{kind:'map'}], ['root','sampleQrTokens',{kind:'map'}],
    ...Object.entries({version:1.4,presentationMode:false,sensitiveLocked:false,sequence:100,logSequence:0})
      .map(([key,value]) => ['state',key,{kind:'value',value}]),
    ...['types','parcels','receipts'].map(key => ['state',key,{kind:'array',ids:[]}]),
    ['state','commands',{kind:'map'}],
  ].map(([group,key,body]) => '(' + quote(JSON.stringify([group,key])) + ",''," + quote(JSON.stringify(body)) + '::jsonb)').join(',\n');
  return `DO $bootstrap$
DECLARE admin_id constant text := '${id}'; identity_hash constant text := '${identity}';
 phone_hash constant text := '${phoneHmac}'; masked constant text := '${phoneMasked}';
BEGIN
  SET LOCAL search_path = senche, pg_catalog, pg_temp;
  PERFORM pg_catalog.pg_advisory_xact_lock(812234091);
  LOCK TABLE gateway_workspace, sys_user, sys_user_identity, sys_mp_allowlist,
             sys_user_role, gateway_warehouse_fragment IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT FROM gateway_workspace WHERE workspace_id <> '${workspace}') THEN
    RAISE EXCEPTION 'Wrong workspace';
  END IF;
  IF NOT EXISTS (SELECT FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id
    WHERE ur.user_id=admin_id AND r.id='super_admin' AND ur.deleted_at IS NULL AND r.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'Reserved admin role missing';
  END IF;
  IF EXISTS (SELECT FROM gateway_workspace WHERE singleton) THEN
    IF EXISTS (SELECT FROM sys_user u
      JOIN sys_user_identity i ON i.user_id=u.id AND i.provider='wechat_openid_sha256'
      JOIN sys_mp_allowlist a ON a.bound_user_id=u.id
      WHERE u.id=admin_id AND u.status='active' AND u.deleted_at IS NULL AND u.phone_hmac=phone_hash
        AND i.openid=identity_hash AND i.deleted_at IS NULL AND a.phone_hmac=phone_hash AND a.active
        AND a.deleted_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())
        AND (a.valid_from IS NULL OR a.valid_from <= now())) THEN RETURN; END IF;
    RAISE EXCEPTION 'Existing workspace does not match active administrator';
  END IF;
  IF EXISTS (SELECT FROM sys_user WHERE id<>admin_id) OR EXISTS (SELECT FROM sys_user_identity)
    OR EXISTS (SELECT FROM sys_mp_allowlist) OR EXISTS (SELECT FROM gateway_warehouse_fragment)
    OR EXISTS (SELECT FROM biz_category) OR EXISTS (SELECT FROM biz_shelf)
    OR NOT EXISTS (SELECT FROM sys_user WHERE id=admin_id AND status='disabled' AND deleted_at IS NULL
      AND version=1 AND password_hash IS NULL AND service_fields='{}'
      AND ((phone_hmac IS NULL AND phone_masked IS NULL) OR (phone_hmac=phone_hash AND phone_masked=masked))) THEN
    RAISE EXCEPTION 'Warehouse already initialized';
  END IF;
  ${apply ? '' : 'RETURN;'}
  INSERT INTO gateway_workspace(workspace_id) VALUES ('${workspace}');
  UPDATE sys_user SET status='active',name='仓库管理员',phone_hmac=phone_hash,phone_masked=masked,
    service_fields=jsonb_build_object('attributes',jsonb_build_object('role','admin','department','样品间'),
      'proof',jsonb_build_object('identity',identity_hash,'verified',false)),version=version+1,updated_at=now()
    WHERE id=admin_id;
  INSERT INTO sys_user_identity(id,user_id,provider,openid)
    VALUES ('wx-sha256/'||identity_hash,admin_id,'wechat_openid_sha256',identity_hash);
  INSERT INTO sys_mp_allowlist(id,phone_hmac,phone_masked,active,bound_user_id,service_fields)
    VALUES (admin_id,phone_hash,masked,true,admin_id,
      jsonb_build_object('name','仓库管理员','createdAt',now(),'updatedAt',now()));
  INSERT INTO biz_shelf(id,name,area,code) VALUES ('shelf-a','A-01','样品间','SHELF-A-01');
  INSERT INTO biz_category(id,parent_id,name,service_fields,sort_order) VALUES
    ${categories.map((row,index) => `(${quote(row.id)},${row.parentId ? quote(row.parentId) : 'NULL'},${quote(row.name)},'{"implicit":true}',${index})`).join(',\n')};
  INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES ${fragments};
END $bootstrap$;`;
}

function executePrivate(sql: string) {
  const tcb = (process.env.PATH || '').split(delimiter).map(dir => join(dir,'tcb')).find(path => existsSync(path));
  if (!tcb) throw Error('CloudBase CLI unavailable');
  // The Node-distributed tcb CLI only accepts --sql as an argument. Supply that
  // argument inside its JS process so identity hashes and masked numbers never
  // appear in OS process arguments or in an intermediate SQL file.
  const program = `const cli=process.argv[1]; const sql=require('node:fs').readFileSync(0,'utf8');
    process.argv=[process.execPath,cli,'db','execute','-r','ap-shanghai','-e','${envId}','--sql',sql,'--json'];
    require(cli);`;
  const env = { ...process.env };
  delete env.SENCHE_INITIAL_ADMIN_OPENID;
  delete env.SENCHE_DEMO_PHONE_BINDING_SECRET;
  const response = execFileSync(process.execPath,['-e',program,realpathSync(tcb)],{
    input:sql, encoding:'utf8', env, timeout:60_000, stdio:['pipe','pipe','pipe'],
  });
  const result = JSON.parse(response);
  if (result.error || !result.data?.RequestId) throw Error('Bootstrap was not acknowledged');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const args=process.argv.slice(2);
    if (args.length > 1 || (args.length && args[0] !== '--apply') || process.stdin.isTTY) throw Error('Invalid command');
    const target=JSON.parse(readFileSync(new URL('../config/demo-target.json',import.meta.url),'utf8'));
    checkTarget(target);
    if (target.envId !== envId || demoWorkspaceId !== workspace) throw Error('Unexpected environment');
    const sql=bootstrapStatement(process.env.SENCHE_INITIAL_ADMIN_OPENID || '',readFileSync(0,'utf8').trim(),
      process.env.SENCHE_DEMO_PHONE_BINDING_SECRET || '',Boolean(args.length));
    executePrivate(sql);
    console.log(args.length ? 'Verified administrator reservation' : 'Verified bootstrap preview');
  } catch {
    console.error('Bootstrap not confirmed. Check the operator identity, private inputs, workspace and migration status.');
    process.exitCode=1;
  }
}
