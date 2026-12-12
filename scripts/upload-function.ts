import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { productionTarget } from '../packages/constants/src/target.ts';

type Dependencies = Record<string, string>;
type PackageManifest = {
  dependencies?: Dependencies;
  optionalDependencies?: Dependencies;
  peerDependencies?: Dependencies;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

const cli = ['exec', '--registry=https://registry.npmjs.org', '--yes', '--package=@cloudbase/cli@3.10.0', '--', 'tcb'];
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const { envId, functionName } = productionTarget;

function stageFunction(source: string, staged: string) {
  const sourcePrefix = source + sep;
  const visited = new Set<string>();
  cpSync(source, staged, { recursive: true, filter: path => path !== join(source, 'node_modules') });

  // The lockfile install is hoisted. Keep only runtime packages reachable within it,
  // at the same relative paths so cloud resolution matches the local build.
  function visit(directory: string) {
    if (visited.has(directory)) return;
    visited.add(directory);
    if (directory !== source) {
      const target = join(staged, relative(source, directory));
      mkdirSync(dirname(target), { recursive: true });
      cpSync(directory, target, {
        recursive: true,
        filter: path => path === directory || basename(path) !== 'node_modules',
      });
    }
    const manifestPath = join(directory, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as PackageManifest;
    const names = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies });
    const resolveFromPackage = createRequire(manifestPath);
    for (const name of names) {
      const candidates = resolveFromPackage.resolve.paths(name + '/') ?? [];
      const resolved = candidates
        .filter(path => path.startsWith(sourcePrefix))
        .map(path => join(path, name))
        .find(path => existsSync(join(path, 'package.json')));
      if (resolved) visit(resolved);
      else if (!Object.hasOwn(manifest.optionalDependencies ?? {}, name) && !manifest.peerDependenciesMeta?.[name]?.optional) {
        throw new Error('缺少云函数运行依赖 ' + name + '，请先重新构建。');
      }
    }
  }
  visit(source);
}

function checkPackage(directory: string, zip: string) {
  const entries = readdirSync(directory, { recursive: true, withFileTypes: true });
  let bytes = 0;
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink() || entry.name.endsWith('.node')) {
      throw new Error('云函数包含本地专用链接或原生扩展: ' + relative(directory, path));
    }
    if (entry.isFile()) bytes += statSync(path).size;
  }
  if (entries.length > 20_000 || bytes > 500_000_000) throw new Error('云函数包超出 CloudBase 代码包限制。');
  execFileSync('zip', ['-qr', zip, '.'], { cwd: directory });
  if (statSync(zip).size > 100_000_000) throw new Error('云函数 ZIP 超出 CloudBase 100 MB 上限。');
}

function verifyProduction(root: string) {
  execFileSync(process.execPath, ['scripts/root-release.ts', 'verify', 'production'], { cwd: root, stdio: 'inherit' });
}

function run() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--check')) throw new Error('用法: npm run upload:function [-- --check]');
  verifyProduction(root);

  const temporary = mkdtempSync(join(tmpdir(), 'senche-function-upload-'));
  try {
    const staged = join(temporary, functionName);
    stageFunction(join(root, 'build', 'tracking-function'), staged);
    checkPackage(staged, join(temporary, 'function.zip'));
    if (args[0] === '--check') {
      console.log('云函数发布包检查通过。');
      return;
    }

    writeFileSync(join(temporary, 'cloudbaserc.json'), JSON.stringify({
      envId, functions: [{ name: functionName, runtime: 'Nodejs24.11', handler: 'index.main', installDependency: false, ignore: [] }],
    }));
    const route = JSON.parse(execFileSync(npm, [...cli, 'fn', 'get-route', functionName, '-e', envId, '--json'], {
      cwd: temporary, encoding: 'utf8',
    }));
    const traffic = route.data?.Traffic;
    const rules = traffic?.Rules;
    if (traffic?.Type !== 'FLOW' || !Array.isArray(rules) || rules.length !== 1 ||
        rules[0].Weight !== 100 || !/^[1-9]\d*$/.test(rules[0].Version)) {
      throw new Error('先将线上流量固定在已经发布的版本，再上传 $LATEST。');
    }
    verifyProduction(root);
    execFileSync(npm, [...cli, 'fn', 'code', 'update', functionName, '-e', envId, '--deployMode', 'cos', '--dir', staged], {
      cwd: temporary, stdio: 'inherit',
    });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

run();
