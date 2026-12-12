import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { miniProgramTargetPath, miniProgramTargetSource } from './production-release.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = join(root, miniProgramTargetPath);
if (process.argv.includes('--check')) {
  if (!existsSync(output) || readFileSync(output, 'utf8') !== miniProgramTargetSource) {
    throw new Error('小程序目标契约副本已过期，请运行 pnpm sync:target。');
  }
} else {
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, miniProgramTargetSource);
  console.log('synced ' + miniProgramTargetPath);
}
