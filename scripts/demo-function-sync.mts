import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

type Release = Record<string, string>;
type Runner = (args: string[]) => void;

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function sameRelease(actual: unknown, expected: Release) {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
  const keys = Object.keys(expected);
  return Object.keys(actual).length === keys.length &&
    keys.every((key) => (actual as Release)[key] === expected[key]);
}

export function syncDemoFunction(root: string, sourceSha: string, run?: Runner): Release {
  if (!/^[a-f0-9]{40}$/.test(sourceSha)) throw new Error('同步需要完整的提交 SHA。');
  const target = readJson(join(root, 'config/demo-target.json')) as Release;
  const expected = { ...target, sourceSha };
  const functionDir = join(root, 'build/demo-functions', target.functionName);
  const local = readJson(join(functionDir, 'demo-release.json'));
  if (!sameRelease(local, expected)) {
    throw new Error('本地演示函数清单与当前提交不一致，请先运行 root-release prepare demo。');
  }
  const execute = run ?? ((args: string[]) => {
    execFileSync('tcb', args, { cwd: root, stdio: 'inherit' });
  });
  const scratch = mkdtempSync(join(tmpdir(), 'senche-demo-sync-'));
  try {
    execute(['--env-id', target.envId, 'fn', 'code', 'update', target.functionName,
      '--dir', functionDir, '--json']);
    const download = join(scratch, 'downloaded');
    execute(['--env-id', target.envId, 'fn', 'code', 'download', target.functionName, download, '--json']);
    const manifest = [
      join(download, 'demo-release.json'),
      join(download, target.functionName, 'demo-release.json'),
    ].find(existsSync);
    if (!manifest || !sameRelease(readJson(manifest), expected)) {
      throw new Error('云端演示函数版本或目标不一致，同步不能报告成功。');
    }
    console.log(`verified deployed demo function ${sourceSha}`);
    return expected;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const [sha, ...extra] = process.argv.slice(2);
    if (extra.length || !sha) throw new Error('用法: node scripts/demo-function-sync.mts <完整 HEAD SHA>');
    syncDemoFunction(root, sha);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
