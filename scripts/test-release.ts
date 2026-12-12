import { execFileSync } from 'node:child_process';

for (const name of ['PG_TEST_URL', 'PG_SHARED_TEST_URL']) {
  if (!process.env[name]) throw new Error(name + ' is required for the full release gate');
}
for (const command of [
  'lint',
  'format:check',
  'typecheck',
  'test:business',
  'test:server',
  'test:postgres',
  'build:release',
  'build:function',
  'test:quality',
]) {
  execFileSync('pnpm', [command], { cwd: process.cwd(), stdio: 'inherit' });
}
