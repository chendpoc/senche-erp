import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';
import ts from 'typescript';

const webRoot = fileURLToPath(new URL('.', import.meta.url));

export async function compileBrowserScripts() {
  const bundle = await build({
    input: join(webRoot, 'src/request/index.ts'),
    resolve: { alias: { '@': join(webRoot, 'src') } },
    platform: 'browser',
    output: { format: 'iife', name: 'SencheWeb' },
    write: false,
  });
  const prelude = bundle.output[0].code;
  const entries = ['access', 'flow', 'excel', 'client'];
  return Object.fromEntries(entries.map(name => {
    const body = readFileSync(join(webRoot, 'src', name + '.ts'), 'utf8');
    const script = ts.transpileModule(body, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    }).outputText;
    return [name, name === 'client' ? prelude + '\n' + script : script];
  }));
}

export async function buildWeb(output: string, compiler: string) {
  execFileSync(process.execPath, [compiler, '-p', join(webRoot, 'tsconfig.json'), '--noEmit'], { stdio: 'inherit' });
  mkdirSync(output, { recursive: true });
  for (const [name, script] of Object.entries(await compileBrowserScripts())) {
    writeFileSync(join(output, name + '.js'), script);
  }
  for (const file of ['index.html', 'style.css']) copyFileSync(join(webRoot, 'src', file), join(output, file));
}

if (import.meta.main) {
  const resolve = createRequire(import.meta.url).resolve;
  await buildWeb(join(webRoot, 'dist'), resolve('typescript/bin/tsc'));
}
