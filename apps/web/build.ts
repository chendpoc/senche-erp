import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';
import { build as viteBuild } from 'vite';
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
  const x6 = await build({
    input: join(webRoot, 'src/flow-x6.ts'),
    platform: 'browser',
    output: { format: 'iife', name: 'SencheX6' },
    write: false,
  });
  const x6Prelude = x6.output[0].code;
  // Preserve the classic script URLs and their shared browser scope.
  const entries = JSON.parse(readFileSync(join(webRoot, 'browser-entries.json'), 'utf8')) as Record<
    string,
    string[]
  >;
  return {
    ...Object.fromEntries(
      Object.entries(entries).map(([name, files]) => {
        const body = files
          .map((file) => readFileSync(join(webRoot, 'src', file + '.ts'), 'utf8'))
          .join('\n');
        const script = ts.transpileModule(body, {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
        }).outputText;
        return [
          name,
          name === 'client' ? prelude + '\n' + script : name === 'x6' ? x6Prelude : script,
        ];
      }),
    ),
  };
}

export async function buildWeb(output: string, compiler: string) {
  execFileSync(process.execPath, [compiler, '-p', join(webRoot, 'tsconfig.json'), '--noEmit'], {
    stdio: 'inherit',
  });
  await viteBuild({
    configFile: join(webRoot, 'vite.config.ts'),
    build: { outDir: output, emptyOutDir: true },
  });
  execFileSync(
    process.execPath,
    [
      createRequire(import.meta.url).resolve('prettier/bin/prettier.cjs'),
      '--write',
      join(webRoot, 'src/admin/vendor/types/admin-components.d.ts'),
    ],
    { stdio: 'inherit' },
  );
  mkdirSync(output, { recursive: true });
  for (const [name, script] of Object.entries(await compileBrowserScripts())) {
    writeFileSync(join(output, name + '.js'), script);
  }
  for (const file of ['legacy.html', 'style.css', 'admin.css'])
    copyFileSync(join(webRoot, 'src', file), join(output, file));
  copyFileSync(
    createRequire(import.meta.url).resolve('ant-design-vue/dist/reset.css'),
    join(output, 'antd.css'),
  );
}

if (import.meta.main) {
  const resolve = createRequire(import.meta.url).resolve;
  await buildWeb(join(webRoot, 'dist'), resolve('typescript/bin/tsc'));
}
