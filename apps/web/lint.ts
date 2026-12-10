import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import config from './eslint.config.ts';
import { lintGroup, scriptGroups } from '../../tools/quality/script-groups.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const entries = JSON.parse(readFileSync(root + 'apps/web/browser-entries.json', 'utf8')) as Record<
  string,
  string[]
>;
const scripts = [
  ...new Set(
    Object.values(entries)
      .flat()
      .map((file) => 'apps/web/src/' + file + '.ts'),
  ),
];
const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: config });
let failures = 0;
for (const group of scriptGroups(scripts, (file) => readFileSync(root + file, 'utf8'), entries)) {
  await lintGroup(eslint, group);
  for (const part of group)
    for (const message of part.messages) {
      console.error(part.file + ':' + message);
      failures++;
    }
}
const results = await eslint.lintFiles([
  'apps/web/src/request/**/*.ts',
  ...(existsSync(root + 'apps/web/src/admin') ? ['apps/web/src/admin/**/*.ts'] : []),
  'apps/web/src/flow-x6.ts',
  'apps/web/build.ts',
  'apps/web/eslint.config.ts',
  'apps/web/lint.ts',
]);
for (const result of results)
  for (const message of result.messages) {
    console.error(
      result.filePath +
        ':' +
        message.line +
        ':' +
        message.column +
        ' ' +
        message.message +
        (message.ruleId ? ' (' + message.ruleId + ')' : ''),
    );
    failures++;
  }
if (failures) process.exitCode = 1;
