import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const owner = '# Managed by senche root release hooks';
const events = ['post-checkout', 'post-commit', 'post-merge', 'post-rewrite'];
const runtime = 'senche-root-release-hooks.mts';
export const disabledClient = 'module.exports = null;\n';
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trimEnd();
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";

function currentRelease(text: string) {
  const match = /^module\.exports = ([\s\S]*);\s*$/.exec(text);
  if (!match) return null;
  try {
    const release = JSON.parse(match[1]);
    if (['demo', 'production'].includes(release?.mode) && /^[a-f0-9]{40}$/.test(release.sourceSha)) {
      return release.sourceSha as string;
    }
  } catch {
    /* Only generated JSON manifests are managed. */
  }
  return null;
}

// Serialise the final client-file read and rename with prepare. Build work stays outside this lock.
export function withClientLock<T>(root: string, action: () => T): T {
  const build = join(root, 'build');
  mkdirSync(build, { recursive: true });
  const lock = join(build, '.root-client-publish-lock');
  const deadline = Date.now() + 5000;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error('等待本机清单写锁超时，请检查准备进程并重新核验。');
      Atomics.wait(sleeper, 0, 0, 25);
    }
  }
  try {
    return action();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

export function invalidate(root: string) {
  // This hook is installed outside the checkout and also runs when switching to pre-workspace branches.
  const projectFile = join(root, 'project.config.json');
  if (!existsSync(projectFile)) return false;
  const { miniprogramRoot } = JSON.parse(readFileSync(projectFile, 'utf8'));
  if (miniprogramRoot && miniprogramRoot !== 'apps/miniprogram/') {
    throw new Error('项目的小程序目录与发布清单不匹配');
  }
  const parents = miniprogramRoot ? ['apps', 'apps/miniprogram', 'apps/miniprogram/config'] : ['config'];
  const dir = join(root, parents[parents.length - 1], 'generated');
  const file = join(dir, 'cloud-release.js');
  if (!existsSync(file)) return false;
  if (parents.some((path) => lstatSync(join(root, path)).isSymbolicLink()) ||
      lstatSync(dir).isSymbolicLink() || !lstatSync(file).isFile()) {
    throw new Error('发布清单不是本工作树的普通文件，请检查 config/generated');
  }
  const original = readFileSync(file, 'utf8');
  const pin = currentRelease(original);
  if (!pin || pin === git(root, 'rev-parse', 'HEAD')) return false;
  return withClientLock(root, () => {
    if (
      !existsSync(file) ||
      readFileSync(file, 'utf8') !== original ||
      pin === git(root, 'rev-parse', 'HEAD')
    ) {
      return false;
    }
    const scratch = mkdtempSync(join(dir, '.invalidate-'));
    try {
      const staged = join(scratch, 'cloud-release.js');
      writeFileSync(staged, disabledClient);
      renameSync(staged, file);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
    console.error('根项目 HEAD 已变化，旧发布清单已失效。请按当前提交重新 prepare 和 verify。');
    return true;
  });
}

function requestRefresh(root: string) {
  // Request a refresh for this project path only; never request an import, login or deployment.
  const refresh = spawnSync('wechatide', ['-c', 'Codex', 'simulator_refresh', '--project', root], {
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 128 * 1024,
    windowsHide: true,
  });
  let accepted = false;
  if (refresh.status === 0) {
    try {
      accepted = JSON.parse(refresh.stdout.slice(refresh.stdout.indexOf('{'))).result?.success === true;
    } catch {
      /* Some older versions do not return a structured acknowledgement. */
    }
  }
  console.error(
    accepted ? '已请求本工作树的模拟器重新编译。' : '模拟器刷新未获确认；请关闭旧会话，重新准备后手动编译。'
  );
}

function install(root: string) {
  const common = resolve(root, git(root, 'rev-parse', '--git-common-dir'));
  const hooks = join(common, 'hooks');
  const configured = spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: root, encoding: 'utf8' });
  if (configured.status !== 0 && configured.status !== 1) throw new Error('无法核对 Git hooks 配置');
  const path = configured.stdout.trim();
  if (configured.status === 0 && path !== hooks) {
    throw new Error(
      '保留现有自定义 core.hooksPath：' + path + '。请按 docs/code-style.md 在原 hooks 中串接。'
    );
  }
  // An existing default hook can be owned by another tool even when core.hooksPath is unset.
  const names = ['pre-commit', 'pre-push', ...events];
  const dest = join(hooks, runtime);
  const runtimeOwner = '// Senche local release hook runtime\n';
  for (const name of [...names, runtime]) {
    const file = join(hooks, name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (
      stat &&
      (!stat.isFile() ||
        !(name === runtime
          ? readFileSync(file, 'utf8').startsWith(runtimeOwner)
          : readFileSync(file, 'utf8').startsWith('#!/bin/sh\n' + owner + '\n')))
    ) {
      throw new Error('保留已有自定义 hook：' + file + '，请手动串接。');
    }
  }
  mkdirSync(hooks, { recursive: true });
  const scratch = mkdtempSync(join(hooks, '.senche-install-'));
  try {
    const copy = join(scratch, runtime);
    writeFileSync(
      copy,
      runtimeOwner + readFileSync(fileURLToPath(import.meta.url), 'utf8').replace(runtimeOwner, '')
    );
    renameSync(copy, dest);
    for (const name of names) {
      const file = join(scratch, name);
      const command =
        name === 'pre-commit' || name === 'pre-push'
          ? `if test -x .githooks/${name}; then exec ./.githooks/${name} "$@"; fi`
          : 'exec ' +
            quote(process.platform === 'win32' ? process.execPath.replaceAll('\\', '/') : process.execPath) +
            ' --experimental-strip-types "$(dirname "$0")/' +
            runtime +
            '" invalidate';
      writeFileSync(file, '#!/bin/sh\n' + owner + '\n' + command + '\n');
      chmodSync(file, 0o755);
      renameSync(file, join(hooks, name));
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  console.log('已安装 Git hooks：' + hooks);
}

function main() {
  const root = git(process.cwd(), 'rev-parse', '--show-toplevel');
  const [action, ...more] = process.argv.slice(2);
  if (more.length || !['install', 'invalidate'].includes(action))
    throw new Error('用法：install | invalidate');
  if (action === 'install') {
    install(root);
    if (invalidate(root)) console.error('安装时发现过期清单，请重新准备并重开模拟器。');
  } else if (invalidate(root)) {
    requestRefresh(root);
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
