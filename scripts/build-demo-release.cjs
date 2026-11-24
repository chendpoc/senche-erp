// Offline only. Build client and deployment sources from the same immutable Git tree.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(path.dirname(module.filename), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 50 * 1024 * 1024 });

const [sourceSha, destination, ...extra] = process.argv.slice(2);
if (extra.length || !/^[a-f0-9]{40}$/.test(sourceSha || '') || !destination) {
  throw new Error('用法: node scripts/build-demo-release.cjs <完整提交 SHA> <尚不存在的输出目录>');
}
if (git('cat-file', '-t', sourceSha).toString().trim() !== 'commit') throw new Error('需要提交 SHA');
const fromCommit = (file) => JSON.parse(git('show', sourceSha + ':' + file));
const target = fromCommit('config/demo-target.json');
const project = fromCommit('project.config.json');
if (project.cloudfunctionRoot === 'build/demo-functions/') {
  throw new Error('该提交使用单根构建，请在对应提交的仓库根运行 scripts/root-release.mts。此脚本只恢复旧版候选。');
}
if (fromCommit('cloudfunctions/sencheWarehouse/demo-release.json') !== null ||
  target.appId !== 'wxdbd4937796c689f8' || target.appId !== project.appid || target.functionName !== 'sencheWarehouseDemo' ||
  target.collection !== 'senche_demo_warehouse' || target.document !== 'demo-20261123' ||
  target.envId !== 'cloud1-d1gwqdgc1e2160a77' || target.imageDirectory !== 'senche-demo/20261123/') {
  throw new Error('演示构建目标越出已授权范围');
}
const archive = git('archive', sourceSha);
const output = path.resolve(destination);
fs.mkdirSync(output);
execFileSync('tar', ['-xf', '-', '-C', output], { input: archive });
const projectFunctionRoot = path.join(output, 'cloudfunctions');
const functionDir = path.join(projectFunctionRoot, target.functionName);
fs.renameSync(path.join(projectFunctionRoot, 'sencheWarehouse'), functionDir);
const release = { ...target, sourceSha };
const manifest = JSON.stringify(release, null, 2);
fs.writeFileSync(path.join(functionDir, 'demo-release.json'), manifest + '\n');
fs.writeFileSync(path.join(output, 'config/cloudbase.js'), 'module.exports = ' + manifest + ';\n');
project.projectname = 'senche-erp demo 20261123';
project.packOptions.ignore.push({ type: 'folder', value: 'scripts' });
fs.writeFileSync(path.join(output, 'project.config.json'), JSON.stringify(project, null, 2) + '\n');
console.log(manifest);
