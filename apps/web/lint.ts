import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import config from './eslint.config.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: config });
let failures = 0;
const results = await eslint.lintFiles([
  'apps/web/src/request/**/*.ts',
  ...(existsSync(root + 'apps/web/src/admin') ? ['apps/web/src/admin/**/*.ts'] : []),
  'apps/web/build.ts',
  'apps/web/eslint.config.ts',
  'apps/web/lint.ts',
  'apps/web/vite.config.ts',
  'apps/web/unocss.config.ts',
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
