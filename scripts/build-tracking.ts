/**
 * 物流适配层的打包入口（CDPF-26）。
 *
 * 源码是 TypeScript（仓库对新增自有代码的要求），而云函数部署入口仍是 CommonJS 的
 * `cloudfunctions/sencheWarehouse/index.js`。这里用 `tools/` 里锁定的 tsc 把
 * `tracking/` 编译成 CommonJS，连同函数目录一起组装成可直接部署的临时包，
 * 再用编译产物跑一遍合成夹具冒烟。
 *
 * 生成物只落在 `build/tracking-function/`（已被 .gitignore 的 `build/` 覆盖），
 * 不入库；删除该目录即回到基线。
 *
 *   pnpm build:function
 *
 * 离线约束：冒烟用注入的替身传输与合成夹具，不发起任何出站请求。
 */
import { copyWorkspaceManifests, packageFunctionWorkspace } from './package-workspace.ts';
import { cleanReleaseSha, productionManifestFile, productionRelease } from './production-release.ts';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OutboundRequest, OutboundResponse, TrackingFacade } from '../cloudfunctions/sencheWarehouse/tracking/types.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const functionSourceDir = join(root, 'cloudfunctions', 'sencheWarehouse');
const isolatedOutput = process.argv[2];
const packageDir = isolatedOutput ?? join(root, 'build', 'tracking-function');
const trackingDir = join(packageDir, 'tracking');
const tsc = join(root, 'tools', 'node_modules', 'typescript', 'bin', 'tsc');
const fixtures = join(root, 'tests', 'fixtures', 'tracking');

function releaseCandidate() {
  if (isolatedOutput || !process.env.SENCHE_WORKSPACE_ID) return;
  const sha = cleanReleaseSha(root);
  if (!sha) return;
  try { return productionRelease(sha, process.env); }
  catch { return undefined; }
}
const release = releaseCandidate();

function fail(message: string): never {
  throw new Error(message);
}

if (!existsSync(tsc)) {
  fail('未找到 tools 里锁定的 typescript：先执行 `pnpm install --frozen-lockfile --ignore-scripts`。');
}

if (isolatedOutput) {
  if (existsSync(packageDir)) fail('隔离函数输出目录必须尚不存在。');
} else {
  rmSync(packageDir, { recursive: true, force: true });
}
mkdirSync(trackingDir, { recursive: true });
execFileSync(process.execPath, [
  tsc, '-p', join(root, 'tools', 'tsconfig.tracking-package.json'), '--outDir', trackingDir,
], { stdio: 'inherit' });

// 函数目录的现有入口与配置原样复制，保持 `main: index.js` 的部署形状；源码 .ts 不入包。
const copied: string[] = [];
const functionFiles = isolatedOutput || release
  ? execFileSync('git', ['ls-files', '-z', '--', 'cloudfunctions/sencheWarehouse/'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(Boolean).map((file) => file.slice('cloudfunctions/sencheWarehouse/'.length))
    .filter((entry) => !entry.includes('/'))
  : readdirSync(functionSourceDir).sort();
for (const entry of functionFiles) {
  const source = join(functionSourceDir, entry);
  if (!statSync(source).isFile() || entry.endsWith('.ts') || entry.startsWith('tsconfig')) continue;
  cpSync(source, join(packageDir, entry));
  copied.push(entry);
}
if (!copied.includes('index.js')) fail('函数包里缺少部署入口 index.js。');

// 源码用 `require('./x.ts')` 引用同级模块（Node 的类型剥离需要显式后缀），
// 编译产物里的同名文件是 .js，所以这里把相对 require 的后缀改写掉并复核没有残留。
const relativeRequire = /(require\(\s*['"])(\.{1,2}\/[^'"]+?)\.ts(['"]\s*\))/g;
const leftover = /require\(\s*['"]\.{1,2}\/[^'"]+\.ts['"]\s*\)/;
let rewritten = 0;
const modules: string[] = [];

function rewrite(dir: string) {
  for (const entry of readdirSync(dir).sort()) {
    const file = join(dir, entry);
    if (statSync(file).isDirectory()) {
      rewrite(file);
      continue;
    }
    if (!entry.endsWith('.js')) continue;
    modules.push(relative(packageDir, file));
    const source = readFileSync(file, 'utf8');
    const updated = source.replace(relativeRequire, '$1$2.js$3');
    if (updated === source) continue;
    if (leftover.test(updated)) fail(`${relative(packageDir, file)}: 仍存在指向 .ts 的 require。`);
    writeFileSync(file, updated);
    rewritten += 1;
  }
}

rewrite(trackingDir);
if (modules.length === 0) fail('编译产物为空，检查 tools/tsconfig.tracking-package.json 的 include。');

// XLSX 的写入库与有界匹配器只部署在 FaaS，由工具锁文件固定版本。
const adminDir = join(packageDir, 'admin');
const adminBuild = mkdtempSync(join(packageDir, '.admin-'));
try {
  execFileSync(process.execPath, [tsc, '-p', join(root, 'tools', 'tsconfig.admin-package.json'), '--outDir', adminBuild], { stdio: 'inherit' });
  cpSync(join(adminBuild, 'cloudfunctions/sencheWarehouse/admin'), adminDir, { recursive: true });
} finally {
  rmSync(adminBuild, { recursive: true, force: true });
}
const exportDir = join(packageDir, 'export');
const exportBuild = mkdtempSync(join(packageDir, '.export-'));
try {
  execFileSync(process.execPath, [
    tsc, '-p', join(root, 'tools', 'tsconfig.export-package.json'), '--outDir', exportBuild,
  ], { stdio: 'inherit' });
  cpSync(join(exportBuild, 'packages', 'database', 'src', 'export'), exportDir, { recursive: true });
} finally {
  rmSync(exportBuild, { recursive: true, force: true });
}
execFileSync(process.execPath, [
  tsc, '-p', join(root, 'tools', 'tsconfig.workflow-package.json'), '--outDir', packageDir,
], { stdio: 'inherit' });
cpSync(join(packageDir, 'cloudfunctions/sencheWarehouse/config'), join(packageDir, 'config'), { recursive: true });
renameSync(join(packageDir, 'cloudfunctions/sencheWarehouse/storage'), join(packageDir, 'storage'));
// The compiled membership adapter remains at package root; warehouse projections resolve from @senche/database.
rmSync(join(packageDir, 'cloudfunctions/sencheWarehouse', 'membership.js'));
const postgresDir = join(packageDir, 'postgres');
const postgresBuild = mkdtempSync(join(packageDir, '.postgres-'));
try {
  execFileSync(process.execPath, [
    tsc, '-p', join(root, 'tools', 'tsconfig.postgres-package.json'), '--outDir', postgresBuild,
  ], { stdio: 'inherit' });
  cpSync(join(postgresBuild, 'packages', 'database', 'src'), postgresDir, { recursive: true });
} finally {
  rmSync(postgresBuild, { recursive: true, force: true });
}
writeFileSync(join(postgresDir, 'package.json'), JSON.stringify({ type: 'module' }));
for (const directory of ['warehouse', 'export']) {
  copyFileSync(join(root, 'packages', 'database', 'src', directory, 'package.json'), join(postgresDir, directory, 'package.json'));
}
cpSync(join(root, 'packages', 'database', 'src', 'sql'), join(postgresDir, 'sql'), { recursive: true });
cpSync(join(root, 'packages', 'database', 'src', 'shared-sql'), join(postgresDir, 'shared-sql'), { recursive: true });
renameSync(join(packageDir, 'cloudfunctions/sencheWarehouse/actions'), join(packageDir, 'actions'));
for (const file of ['onsite-platform.js', 'onsite-release.js', 'onsite-runtime.js']) {
  cpSync(join(packageDir, 'cloudfunctions/sencheWarehouse', file), join(packageDir, file));
}
modules.length = 0;
rewrite(packageDir);
const toolsRequire = createRequire(join(root, 'tools', 'package.json'));
cpSync(toolsRequire.resolve('exceljs/dist/exceljs.min.js'), join(exportDir, 'exceljs.cjs'));
cpSync(toolsRequire.resolve('re2js'), join(exportDir, 're2.cjs'));
for (const library of ['exceljs', 're2js']) {
  cpSync(join(root, 'tools', 'node_modules', library, 'LICENSE'), join(exportDir, library + '-LICENSE'));
}
for (const library of ['exceljs.cjs', 're2.cjs']) {
  cpSync(join(exportDir, library), join(postgresDir, 'export', library));
}
// Install only the production dependency graph from the workspace lock. A hoisted
// install keeps the deployed function independent of workspace symlinks.
const dependencyBuild = mkdtempSync(join(packageDir, '.runtime-'));
try {
  const importer = join(dependencyBuild, 'cloudfunctions', 'sencheWarehouse');
  mkdirSync(importer, { recursive: true });
  for (const file of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json']) {
    cpSync(join(root, file), join(dependencyBuild, file));
  }
  copyWorkspaceManifests(root, dependencyBuild);
  cpSync(join(functionSourceDir, 'package.json'), join(importer, 'package.json'));
  const args = ['--filter', 'senche-warehouse', '--config.node-linker=hoisted', 'install',
    '--prod', '--offline', '--frozen-lockfile', '--ignore-scripts'];
  const pnpm = process.env.npm_execpath;
  if (pnpm && /pnpm(?:\.c?js)?$/i.test(pnpm)) {
    execFileSync(process.execPath, [pnpm, ...args], { cwd: dependencyBuild, stdio: 'inherit' });
  } else {
    execFileSync('pnpm', args, { cwd: dependencyBuild, stdio: 'inherit', shell: process.platform === 'win32' });
  }
  renameSync(join(dependencyBuild, 'node_modules'), join(packageDir, 'node_modules'));
} finally {
  rmSync(dependencyBuild, { recursive: true, force: true });
}
packageFunctionWorkspace(root, packageDir);
// Node caches package exports on the first require beneath the output directory.
// 冒烟：只加载编译产物，用合成夹具与替身传输验证契约，不触达供应商。
const requireBuilt = createRequire(import.meta.url);
const tracking = requireBuilt(join(trackingDir, 'index.js')) as TrackingFacade;
const delivered = readFileSync(join(fixtures, 'kuaidi100-delivered.json'), 'utf8');
const calls: OutboundRequest[] = [];
const query = tracking.createTrackingService({
  config: { provider: 'kuaidi100', credentials: { customer: 'smoke-customer', key: 'smoke-key' }, timeoutMs: 50 },
  http: (request: OutboundRequest): OutboundResponse => {
    calls.push(request);
    return { status: 200, body: delivered };
  },
  clock: () => new Date('2026-11-23T05:00:00.000Z'),
  nextRequestId: () => 'smoke-request',
});

const found = await query({ carrier: '顺丰速运', trackingNo: 'SF0000000000000' }, { verification: { phone: '13800001234' } });
if (found.outcome !== 'FOUND' || found.status !== 'delivered' || found.events.length !== 4) {
  fail(`冒烟失败：期望 FOUND/delivered/4 条轨迹，实际 ${found.outcome}/${found.status}/${found.events.length}。`);
}
if (JSON.stringify(found).includes('SF0000000000000')) fail('冒烟失败：回包泄露了完整运单号。');
if (calls.length !== 1) fail(`冒烟失败：期望一次出站，实际 ${calls.length} 次。`);

const before = calls.length;
let rejected = '';
try {
  await query({ carrier: '顺丰速运', trackingNo: 'SF0000000000000' });
} catch (error) {
  rejected = (error as { code?: string }).code ?? '';
}
if (rejected !== 'VERIFICATION_REQUIRED') fail(`冒烟失败：缺核验字段应在前置拒绝，实际 ${rejected || '未抛错'}。`);
if (calls.length !== before) fail('冒烟失败：前置拒绝仍然发起了出站。');

// 有数据但轨迹全部不可校验属于上游数据问题，不能呈现为供应商确认的无轨迹。
const invalidQuery = tracking.createTrackingService({
  config: { provider: 'kuaidi100', credentials: { customer: 'smoke-customer', key: 'smoke-key' }, timeoutMs: 50 },
  http: (): OutboundResponse => ({
    status: 200,
    body: JSON.stringify({ state: '3', data: [{ ftime: '2026-02-30 10:00:00', context: '不存在的日期' }] }),
  }),
  nextRequestId: () => 'smoke-invalid',
});
let invalidCode = '';
let invalidProviderCode = '';
try {
  await invalidQuery({ carrier: '顺丰速运', trackingNo: 'SF0000000000000' }, { verification: { phone: '13800001234' } });
} catch (error) {
  invalidCode = (error as { code?: string }).code ?? '';
  invalidProviderCode = (error as { providerCode?: string }).providerCode ?? '';
}
if (invalidCode !== 'UPSTREAM_ERROR' || invalidProviderCode !== 'NO_VALID_TRACE') {
  fail(`冒烟失败：全部无效轨迹应归为 UPSTREAM_ERROR/NO_VALID_TRACE，实际 ${invalidCode || '未抛错'}/${invalidProviderCode}。`);
}

// Offline smoke only: never inherit a real workspace or provide a production fallback.
process.env.SENCHE_WORKSPACE_ID = '0000000000000000';
const resolveFromIndex = createRequire(join(packageDir, 'index.js'));
const sourceManifest = JSON.parse(readFileSync(join(functionSourceDir, 'package.json'), 'utf8'));
for (const subpath of Object.keys(sourceManifest.exports)) {
  resolveFromIndex.resolve(sourceManifest.name + subpath.slice(1));
}
if (typeof resolveFromIndex('@senche/database/auth').authenticate !== 'function' ||
    typeof resolveFromIndex('senche-warehouse/workflow/definition').parseDefinition !== 'function') {
  fail('部署包的鉴权或流程公共模块无法加载。');
}
if (typeof resolveFromIndex('./index.js').main !== 'function') fail('部署入口未导出 main 函数。');
const exportPackage = resolveFromIndex('./export');
if (typeof resolveFromIndex('./handler').createHandler !== 'function' ||
    typeof resolveFromIndex('./cloudfunctions/sencheWarehouse/workflow/service').createWorkflowService !== 'function' ||
    typeof resolveFromIndex('@senche/utils/form-schema').parseSchema !== 'function' ||
    typeof resolveFromIndex('./cloudfunctions/sencheWarehouse/workflow/onsite-definition').parseOnsiteRelease !== 'function' ||
    typeof resolveFromIndex('./onsite-platform').createOnsitePlatform !== 'function') {
  fail('部署包中缺少工作流或共享表单协议。');
}
const exportDependencies = createRequire(join(exportDir, 'index.js'));
if (typeof exportPackage.run !== 'function' ||
    typeof exportDependencies('./exceljs.cjs').Workbook !== 'function' ||
    !exportDependencies('./re2.cjs').RE2JS.compile('^杯$').matcher('杯').find()) {
  fail('部署包中缺少 XLSX 生成或模式匹配组件。');
}

// 核对物流适配层和独立额度模块也能由函数入口加载。
if (!resolveFromIndex.resolve('./tracking').endsWith(join('tracking', 'index.js'))) {
  fail('冒烟失败：部署包里的 index.js 解析不到编译后的 tracking 模块。');
}
if (typeof tracking.reserveQuota !== 'function' || typeof tracking.createMemoryQuotaStore !== 'function' ||
  typeof tracking.readLimits !== 'function') {
  fail('冒烟失败：编译产物里缺少独立额度存储的入口。');
}
// 额度走独立文档的 CAS：同票第二次、供应商日额度到顶、条目容量不足都必须拒绝，且不淘汰有效租约。
const quotaStore = tracking.createMemoryQuotaStore();
const limits = { ...tracking.LIMITS, providerDailyLimit: 2, maxLeases: 2 };
const admitted = await tracking.reserveQuota({ store: quotaStore, ticket: 'smoke-ticket', member: 'smoke-member', now: 1, limits });
if (!admitted.admitted) fail('冒烟失败：额度判定拒绝了全新成员的首个查询。');
const repeated = await tracking.reserveQuota({ store: quotaStore, ticket: 'smoke-ticket', member: 'smoke-member', now: 2, limits });
if (repeated.admitted || repeated.reason !== 'RATE_LIMITED') fail(`冒烟失败：同票重复查询应限流，实际 ${JSON.stringify(repeated)}。`);
const second = await tracking.reserveQuota({ store: quotaStore, ticket: 'smoke-ticket-2', member: 'smoke-member', now: 3, limits });
if (!second.admitted) fail('冒烟失败：额度未到顶时第二票应放行。');
const overQuota = await tracking.reserveQuota({ store: quotaStore, ticket: 'smoke-ticket-3', member: 'smoke-member', now: 4, limits });
if (overQuota.admitted || overQuota.reason !== 'PROVIDER_QUOTA') fail(`冒烟失败：供应商日额度到顶应拒绝，实际 ${JSON.stringify(overQuota)}。`);
const tightLimits = { ...tracking.LIMITS, maxLeases: 1 };
const tight = tracking.createMemoryQuotaStore();
await tracking.reserveQuota({ store: tight, ticket: 'cap-ticket-1', member: 'cap-member', now: 5, limits: tightLimits });
const overCapacity = await tracking.reserveQuota({ store: tight, ticket: 'cap-ticket-2', member: 'cap-member', now: 6, limits: tightLimits });
if (overCapacity.admitted || overCapacity.reason !== 'CAPACITY') fail(`冒烟失败：额度条目满了应拒绝，实际 ${JSON.stringify(overCapacity)}。`);
if (tight.snapshot().quota.leases['cap-ticket-1'] === undefined) fail('冒烟失败：容量不足时不得淘汰仍有效的租约。');

const damagedQuota = { ...tight.snapshot().quota, leases: { 'cap-ticket-1': { until: 'invalid' } } };
const damaged = tracking.createMemoryQuotaStore(damagedQuota, { revision: 7 });
const refused = await tracking.reserveQuota({ store: damaged, ticket: 'cap-ticket-1', member: 'cap-member', now: 6, limits: tightLimits });
if (refused.admitted || refused.reason !== 'UNAVAILABLE' ||
    JSON.stringify(await damaged.read()) !== JSON.stringify({ revision: 7, quota: damagedQuota })) {
  fail('冒烟失败：损坏的额度记录必须拒绝且原样保留。');
}

if (release && cleanReleaseSha(root) === release.sourceSha) {
  writeFileSync(join(packageDir, productionManifestFile), JSON.stringify(release, null, 2) + '\n');
  console.log(`stamped production ${release.sourceSha}`);
}
console.log(`built ${relative(root, packageDir)}`);
console.log(`compiled modules ${modules.length}`);
console.log(`copied function files ${copied.length}: ${copied.join(', ')}`);
console.log(`rewritten require .ts -> .js ${rewritten}`);
console.log(`smoke FOUND ${found.status} ${found.events.length} events · 无效轨迹 UPSTREAM_ERROR/${invalidProviderCode} · 前置拒绝零出站 · 部署包可解析 tracking · 独立额度文档已接线（同票/供应商额度/容量/坏记录均拒绝）`);
console.log('smoke 已加载含生产依赖的函数入口。真实环境接线须在部署后核对。');
