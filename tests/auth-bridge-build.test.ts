import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('authBridge build keeps cloud dependencies installable', () => {
  execFileSync(process.execPath, ['scripts/build-auth-bridge.ts'], { cwd: root });
  const manifest = JSON.parse(readFileSync(new URL('../build/authBridge/package.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(manifest.dependencies), ['wx-server-sdk']);
  const source = readFileSync(new URL('../build/authBridge/index.js', import.meta.url), 'utf8');
  assert.match(source, /require\("\.\/environment\.js"\)/);
  assert.doesNotMatch(source, /require\("@senche\/constants"\)/);
  const environment = readFileSync(new URL('../build/authBridge/environment.js', import.meta.url), 'utf8');
  assert.match(environment, /WX_BRIDGE_SIGNING_KEY/);
  assert.match(environment, /WX_APP_ID/);
  assert.equal(existsSync(new URL('../build/authBridge/package-lock.json', import.meta.url)), false);
  assert.equal(existsSync(new URL('../build/authBridge/node_modules', import.meta.url)), false);
});
