import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageWorkspaceModules } from './package-workspace.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = 'scripts/simulator-preview/warehouse-api.cts';
const warehouseModules = 'packages/database/src/warehouse';
const nativeRoot = 'apps/miniprogram/';
const included = ['app.json', 'app.d.ts', 'app.wxss', 'sitemap.json', 'theme.json', 'assets', 'behaviors', 'components',
  'miniprogram_npm', 'pages', 'services', 'styles', 'utils', 'vendor', 'demos'];
const replaced = new Set(['services/cloudbase.js', 'services/warehouse-api.js']);
const source = (path: string) => join(root, path);

if (!existsSync(source(fixture))) throw new Error('缺少本地审核预览数据。');
const workspace = process.argv[2] || join(root, 'build', 'simulator-preview');
mkdirSync(workspace, { recursive: true });
const output = mkdtempSync(join(workspace, 'session-'));
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...included.map((file) => nativeRoot + file), warehouseModules, 'services/mock-api.js'],
  { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
for (const path of new Set(files)) {
  const copiedPath = path.startsWith(nativeRoot) ? path.slice(nativeRoot.length) : path;
  const warehouseSource = path.startsWith(warehouseModules + '/');
  const runtimePath = warehouseSource && path.endsWith('.ts') ? copiedPath.slice(0, -3) + '.js' : copiedPath;
  if (replaced.has(runtimePath) || !existsSync(source(path)) || !lstatSync(source(path)).isFile()) continue;
  const target = join(output, runtimePath);
  mkdirSync(dirname(target), { recursive: true });
  if (path === 'services/mock-api.js') {
    const input = readFileSync(source(path), 'utf8');
    writeFileSync(target, input.replace('/warehouse/index.ts', '/warehouse/index.js'));
  } else if (!warehouseSource) {
    copyFileSync(source(path), target);
  } else {
    const input = readFileSync(source(path), 'utf8');
    const javascript = path.endsWith('.ts') ? stripTypeScriptTypes(input) : input;
    const statuses = relative(dirname(target), join(output, 'miniprogram_npm/@senche/constants/sample-status.js')).split(sep).join('/');
    const dateTime = relative(dirname(target), join(output, 'miniprogram_npm/@senche/utils/date-time.js')).split(sep).join('/');
    const bundled = javascript.replaceAll("require('@senche/constants')", `require('${statuses}')`)
      .replaceAll("require('@senche/utils/date-time')", `require('${dateTime}')`);
    writeFileSync(target, bundled.replace(/(require\(\s*['"]\.{1,2}\/[^'"]+?)\.ts(['"]\s*\))/g, '$1.js$2'));
  }
}
const workspacePackages = join(output, '.workspace');
packageWorkspaceModules(root, workspacePackages);
const dateTimeTarget = join(output, 'miniprogram_npm/@senche/utils/date-time.js');
mkdirSync(dirname(dateTimeTarget), { recursive: true });
copyFileSync(join(workspacePackages, '@senche/utils/src/date-time.js'), dateTimeTarget);
cpSync(source('packages/utils/node_modules/dayjs'), join(output, 'node_modules/dayjs'), { recursive: true, dereference: true });
rmSync(workspacePackages, { recursive: true, force: true });
const previewService = stripTypeScriptTypes(readFileSync(source(fixture), 'utf8'));
writeFileSync(join(output, 'services', 'warehouse-api.js'), previewService);
writeFileSync(join(output, 'app.js'), `App({
  onLaunch() {
    if (wx.getDeviceInfo().platform !== 'devtools') throw new Error('此项目仅供微信开发者工具本地模拟。');
  },
});\n`);

const project = JSON.parse(readFileSync(source('project.config.json'), 'utf8'));
delete project.cloudfunctionRoot;
delete project.miniprogramRoot;
// Nightly only opens projects with a registered AppID. Distribution and runtime checks keep this copy offline.
project.projectname = 'Senche ERP · 本地模拟';
const blockDistribution = 'node -e "process.stderr.write(\'Local simulator only.\'); process.exit(1)"';
project.scripts = { beforePreview: blockDistribution, beforeUpload: blockDistribution };
project.packOptions = {
  ignore: project.packOptions.ignore.filter(({ value }: { value: string }) => !['services/mock-api.js', 'cloudfunctions'].includes(value)),
  include: [],
};
writeFileSync(join(output, 'project.config.json'), JSON.stringify(project, null, 2) + '\n');
console.log(output);
