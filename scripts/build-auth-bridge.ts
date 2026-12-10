import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../tools/package.json', import.meta.url));
const ts = require('typescript') as typeof import('../tools/node_modules/typescript');
const source = new URL('../cloudfunctions/authBridge/',import.meta.url);
const dest = new URL('../build/authBridge/',import.meta.url);
await mkdir(dest,{recursive:true});
const file = new URL('index.ts',source);
const {outputText, diagnostics} = ts.transpileModule(await readFile(file,'utf8'),{
  fileName:fileURLToPath(file), reportDiagnostics:true,
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
});
if (diagnostics?.length) throw new Error('Invalid WeChat bridge source');
await writeFile(new URL('index.js',dest),outputText);
const manifest = JSON.parse(await readFile(new URL('package.json',source),'utf8'));
manifest.type = 'commonjs';
await writeFile(new URL('package.json',dest),JSON.stringify(manifest,null,2)+'\n');
await cp(new URL('config.json',source),new URL('config.json',dest));
console.log('Built build/authBridge for CloudBase cloud dependency installation');
