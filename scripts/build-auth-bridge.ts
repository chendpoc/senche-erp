import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../tools/package.json', import.meta.url));
const ts = require('typescript') as typeof import('../tools/node_modules/typescript');
const source = new URL('../cloudfunctions/authBridge/',import.meta.url);
const dest = new URL('../build/authBridge/',import.meta.url);
await rm(dest,{recursive:true,force:true});
await mkdir(dest,{recursive:true});
const file = new URL('index.ts',source);
const compilerOptions = {module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022};
const {outputText, diagnostics} = ts.transpileModule(await readFile(file,'utf8'),{
  fileName:fileURLToPath(file), reportDiagnostics:true, compilerOptions,
});
if (diagnostics?.length) throw new Error('Invalid WeChat bridge source');
const bridgeOutput = outputText.replace('require("@senche/constants")','require("./environment.js")');
if (bridgeOutput === outputText) throw new Error('Missing WeChat bridge environment import');
await writeFile(new URL('index.js',dest),bridgeOutput);
const environmentFile = new URL('../packages/constants/src/http.ts',import.meta.url);
const environment = ts.transpileModule(await readFile(environmentFile,'utf8'),{
  fileName:fileURLToPath(environmentFile), reportDiagnostics:true, compilerOptions,
});
if (environment.diagnostics?.length) throw new Error('Invalid WeChat bridge environment source');
await writeFile(new URL('environment.js',dest),environment.outputText);
const manifest = JSON.parse(await readFile(new URL('package.json',source),'utf8'));
manifest.type = 'commonjs';
delete manifest.dependencies['@senche/constants'];
await writeFile(new URL('package.json',dest),JSON.stringify(manifest,null,2)+'\n');
await cp(new URL('config.json',source),new URL('config.json',dest));
console.log('Built build/authBridge for CloudBase cloud dependency installation');
