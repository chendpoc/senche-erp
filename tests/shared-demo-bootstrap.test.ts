import assert from 'node:assert/strict';
import test from 'node:test';
import { bootstrapStatement } from '../scripts/demo-shared-bootstrap.mts';

test('operator bootstrap validates and hashes private inputs before building the transaction', () => {
  const wx='wx-test-account-123456789012';
  const phone='13900000001';
  const secret='x'.repeat(32);
  const statement=bootstrapStatement(wx, phone, secret, true);
  for (const raw of [wx, phone, secret]) assert.equal(statement.includes(raw),false);
  assert.ok(statement.includes('139****0001'));
  assert.ok(statement.includes('65bfcd63b4754c74'));
  assert.throws(() => bootstrapStatement('short',phone,secret,true));
  assert.throws(() => bootstrapStatement(wx,phone,'',true));
  assert.throws(() => bootstrapStatement(wx,'invalid',secret,true));
  const preview=bootstrapStatement(wx,phone,secret,false);
  assert.ok(preview.includes('RETURN;\n  INSERT INTO gateway_workspace'));
  assert.equal(statement.includes('RETURN;\n  INSERT INTO gateway_workspace'),false);
});

test('private admin bootstrap uses the installed tcb and keeps operator inputs out of its launch arguments', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, rmSync, writeFileSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, delimiter } = await import('node:path');
  const scratch = mkdtempSync(join(tmpdir(), 'senche-private-bootstrap-'));
  try {
    const openid = 'wx-test-account-987654321098';
    const phone = '13900000001';
    const secret = '1234567890'.repeat(4);
    const trace = join(scratch, 'trace.json');
    writeFileSync(join(scratch, 'tcb'), `#!/usr/bin/env node
      const {writeFileSync}=require('node:fs');
      const sql=process.argv[process.argv.indexOf('--sql')+1];
      const inputs=[process.env.SENCHE_INITIAL_ADMIN_OPENID,process.env.SENCHE_DEMO_PHONE_BINDING_SECRET].filter(Boolean);
      writeFileSync(process.env.TEST_TRACE, JSON.stringify({launch:process.execArgv,options:process.argv.slice(2,8),inputs,hasSql:sql.startsWith('DO $bootstrap$')}));
      console.log(JSON.stringify({data:{RequestId:'test'}}));
    `, {mode:0o700});
    const script = new URL('../scripts/demo-shared-bootstrap.mts',import.meta.url);
    const { fileURLToPath } = await import('node:url');
    const message = execFileSync(process.execPath,[fileURLToPath(script)], {
      encoding:'utf8',input:phone,env:{...process.env,PATH:scratch+delimiter+process.env.PATH,TEST_TRACE:trace,
        SENCHE_INITIAL_ADMIN_OPENID:openid,SENCHE_DEMO_PHONE_BINDING_SECRET:secret},
    });
    assert.match(message,/Verified bootstrap preview/);
    const child=JSON.parse(readFileSync(trace,'utf8'));
    assert.deepEqual(child.options,['db','execute','-r','ap-shanghai','-e','combined-pony-d8g6eu28363d20b29']);
    assert.deepEqual(child.inputs,[]);
    assert.equal(child.hasSql,true);
    for(const value of [openid,phone,secret,'139****0001']) assert.equal(JSON.stringify(child).includes(value),false);
  } finally {
    rmSync(scratch,{recursive:true,force:true});
  }
});
