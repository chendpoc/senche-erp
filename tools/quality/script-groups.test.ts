import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ESLint } from 'eslint';
import config from './eslint.config.ts';
import { lintGroup, scriptGroups } from './script-groups.ts';

test('classic-script lint follows the build manifest and reports unused bindings at their source', async () => {
  const sources: Record<string, string> = {
    'apps/web/src/view.ts': 'function render() { return 42; }\n',
    'apps/web/src/client.ts': 'render();\nconst unused = 7;\n',
  };
  const [parts] = scriptGroups(Object.keys(sources), file => sources[file], { client: ['view', 'client'] });
  await lintGroup(new ESLint({ overrideConfigFile: true, overrideConfig: config }), parts);
  assert.deepEqual(parts[0].messages, []);
  assert.equal(parts[1].messages.length, 1);
  assert.match(parts[1].messages[0], /^2:7 'unused'.*no-unused-vars/);
  assert.throws(() => scriptGroups(Object.keys(sources), file => sources[file], { client: ['view', 'view'] }), /repeated/);
  assert.deepEqual(scriptGroups([], () => '', { x6: [] }), []);
});
