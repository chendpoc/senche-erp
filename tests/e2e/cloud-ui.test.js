const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { WRITE_ACK, fingerprintTarget } = require('./target');

const root = path.resolve(__dirname, '../..');

function executable(file, source) {
  fs.writeFileSync(file, source, { mode: 0o755 });
}

test('script rejects a different running page target before cloud reads or UI writes', () => {
  const temporary = fs.mkdtempSync(path.join(process.cwd(), '.e2e-script-test-'));
  const runId = 'E2E-script-target-mismatch';
  const evidenceDirectory = path.join(root, 'docs', 'e2e-runs', runId);
  const bin = path.join(temporary, 'bin');
  const callsFile = path.join(temporary, 'calls.jsonl');
  fs.mkdirSync(bin);

  try {
    executable(path.join(bin, 'pgrep'), '#!/usr/bin/env node\nconsole.log("12345");\n');
    executable(path.join(bin, 'swift'), `#!/usr/bin/env node
require('node:fs').appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({ tool: 'native', args: process.argv.slice(2) }) + '\\n');
`);
    executable(path.join(bin, 'wechatide'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({ tool: args[2], args }) + '\\n');
if (args[2] === 'automation_evaluate') {
  console.log(JSON.stringify({ ok: true, result: { result: {
    state: 'initialized',
    appId: 'wx-e2e-test',
    functionName: 'sencheWarehouse',
    envId: 'different-page-env'
  } } }));
} else {
  console.log(JSON.stringify({ ok: true, result: {} }));
}
`);

    const target = {
      functionName: 'sencheWarehouse',
      envId: 'isolated-test-env',
      collection: 'e2e_warehouse',
      document: 'cdpf-8',
    };
    const fingerprint = fingerprintTarget(target);
    const result = spawnSync(process.execPath, [path.join(root, 'tests/e2e/cloud-ui.e2e.js')], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH || ''}`,
        SENCHE_E2E_FUNCTION: target.functionName,
        SENCHE_E2E_ENV_ID: target.envId,
        SENCHE_E2E_COLLECTION: target.collection,
        SENCHE_E2E_DOCUMENT: target.document,
        SENCHE_E2E_EXPECTED_FINGERPRINT: fingerprint,
        SENCHE_E2E_RUN_ID: runId,
        SENCHE_E2E_WRITE_ACK: WRITE_ACK,
        SENCHE_E2E_ALLOWED_TARGET_FINGERPRINTS: JSON.stringify([fingerprint]),
        SENCHE_E2E_APPID: 'wx-e2e-test',
        SENCHE_E2E_IDE_CONFIG: 'fake-config',
        SENCHE_E2E_WECHATIDE: path.join(bin, 'wechatide'),
      },
    });

    assert.equal(result.status, 1, result.stderr || result.stdout);
    const calls = fs.readFileSync(callsFile, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(calls.map((call) => call.tool), ['automation_evaluate']);
    assert.equal(calls.some((call) => call.args.includes('cloud_db_read_doc')), false);
    assert.equal(calls.some((call) => call.tool === 'native'), false);
    const failure = JSON.parse(fs.readFileSync(path.join(evidenceDirectory, 'result.json'), 'utf8')).failure;
    assert.match(failure, /实际 envId 与声明不一致/);
  } finally {
    fs.rmSync(evidenceDirectory, { recursive: true, force: true });
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
