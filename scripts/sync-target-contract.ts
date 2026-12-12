import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { productionTarget } from '../packages/constants/src/target.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = join(root, 'apps/miniprogram/config/target-contract.json');
const expected = JSON.stringify(productionTarget, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if (!existsSync(output) || readFileSync(output, 'utf8') !== expected) {
    throw new Error('小程序目标契约副本已过期，请运行 pnpm sync:target。');
  }
} else {
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, expected);
  console.log('synced apps/miniprogram/config/target-contract.json');
}
