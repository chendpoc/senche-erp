import { packageWorkspaceModules } from './package-workspace.ts';
import { cpSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const root = fileURLToPath(new URL('..', import.meta.url));
const build = join(root, 'build');
mkdirSync(build, { recursive: true });
const probeOnly = process.argv[2] === '--probe';
const output = mkdtempSync(join(build, probeOnly ? 'cloudrun-probe-' : 'cloudrun-preview-'));
if (probeOnly) {
  for (const name of ['Dockerfile','server.ts']) cpSync(join(root,'services/warehouse-server',name),join(output,name));
  for (const name of ['start.ts','verify.ts']) cpSync(join(root,'scripts/cloudrun-probe',name),join(output,name));
  console.log(output);
  process.exit(0);
}
const assets = join(output, 'assets');
mkdirSync(assets);
execFileSync('pnpm', ['build:web'], { cwd: root, stdio: 'inherit' });
for (const file of ['index.html','style.css','client.js','access.js','x6.js','flow.js','excel.js']) {
  cpSync(join(root,'apps/web/dist',file), join(assets,file));
}
// The admin adapter has no runtime imports outside the Node standard library.
execFileSync(process.execPath, [join(root,'tools/node_modules/typescript/bin/tsc'),
  join(root,'cloudfunctions/sencheWarehouse/admin/http.ts'), '--target','ES2022','--module','commonjs',
  '--skipLibCheck','--typeRoots',join(root,'tools/node_modules/@types'),'--outDir',assets], {stdio:'inherit'});
writeFileSync(join(assets,'package.json'), '{"type":"commonjs"}\n');
for (const file of ['Dockerfile','start.ts','server.ts','admin.ts','bridge-http.ts']) {
  cpSync(join(root,'services/warehouse-server',file), join(output,file));
}
const source = join(root,'cloudfunctions/sencheWarehouse');
mkdirSync(join(output,'postgres'));
cpSync(join(source, 'config'), join(output, 'config'), { recursive: true });
mkdirSync(join(output,'storage'));
cpSync(join(source, 'storage/image-format.ts'), join(output, 'storage/image-format.ts'));
for (const name of ['bridge','shared-mp-auth','shared-web-snapshot','shared-warehouse-read','gateway-fragments','snapshot-codec','flow-runtime','flow-fields','flow-preset','flow-attachment','excel-layout','excel-layout-source','excel-layout-styles','shared-web-session','shared-web-allowlist','shared-rpc','rbac-access','rbac-store','rbac-import','auth','auth-captcha']) {
  cpSync(join(source,'postgres',name+'.ts'), join(output,'postgres',name+'.ts'));
}
for (const dir of ['actions', 'audit', 'db', 'flow-runtime', 'projection']) {
  cpSync(join(source, 'postgres', dir), join(output, 'postgres', dir), { recursive: true });
}
for (const name of ['membership.js','warehouse.js']) cpSync(join(source,name),join(output,name));
cpSync(join(source,'warehouse'),join(output,'warehouse'),{recursive:true});
mkdirSync(join(output,'export'));
cpSync(join(source,'export/index.ts'),join(output,'export/index.ts'));
cpSync(join(root,'tools/node_modules/re2js',JSON.parse(readFileSync(join(root,'tools/node_modules/re2js/package.json'),'utf8')).main),join(output,'export/re2.cjs'));
cpSync(join(root,'tools/node_modules/exceljs/dist/exceljs.min.js'),join(output,'export/exceljs.cjs'));
cpSync(join(root,'tools/node_modules/re2js/LICENSE'),join(output,'export/LICENSE-re2js'));
cpSync(join(root,'tools/node_modules/exceljs/LICENSE'),join(output,'export/LICENSE-exceljs'));
mkdirSync(join(output,'node_modules'));
packageWorkspaceModules(root, join(output, 'node_modules'));
cpSync(join(source,'node_modules/zod'),join(output,'node_modules/zod'),{recursive:true,dereference:true});
console.log(output);
