import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = 'scripts/simulator-preview/warehouse-api.cts';
const warehouse = 'cloudfunctions/sencheWarehouse/warehouse.js';
const nativeRoot = 'apps/miniprogram/';
const included = ['app.json', 'app.d.ts', 'app.wxss', 'sitemap.json', 'theme.json', 'assets', 'behaviors', 'components',
  'miniprogram_npm', 'pages', 'services', 'styles', 'utils', 'vendor', 'demos'];
const replaced = new Set(['services/cloudbase.js', 'services/warehouse-api.js']);
const source = (path: string) => join(root, path);

if (!existsSync(source(fixture))) throw new Error('缺少本地审核预览数据。');
const workspace = join(root, 'build', 'simulator-preview');
mkdirSync(workspace, { recursive: true });
const output = mkdtempSync(join(workspace, 'session-'));
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...included.map((file) => nativeRoot + file), warehouse, 'services/mock-api.js'],
  { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
for (const path of new Set(files)) {
  const runtimePath = path.startsWith(nativeRoot) ? path.slice(nativeRoot.length) : path;
  if (replaced.has(runtimePath) || !existsSync(source(path)) || !lstatSync(source(path)).isFile()) continue;
  const target = join(output, runtimePath);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source(path), target);
}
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
