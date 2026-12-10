import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import ts from 'typescript';

// TypeScript checks @/ against src. Node runs the emitted dist tree.
function resolveLocalImports(code: string, source: string) {
  for (const ref of ts.preProcessFile(code).importedFiles.reverse()) {
    if (!ref.fileName.startsWith('@/')) continue;
    const target = (source === 'test' ? '../dist/' : './') + ref.fileName.slice(2);
    code = code.slice(0, ref.pos + 1) + target + code.slice(ref.end + 1);
  }
  return code;
}

// Emit Nest decorator metadata, retaining the source directory depth for native ESM
// imports of the existing PostgreSQL modules that ship with the application.
for (const [source, dest] of [
  ['src', 'dist'],
  ['test', 'dist-test'],
]) {
  const input = new URL(source + '/', import.meta.url);
  if (!existsSync(input)) continue;
  const output = new URL(dest + '/', import.meta.url);
  await rm(output, { recursive: true, force: true });
  await mkdir(output);
  for (const file of await readdir(new URL(source + '/', import.meta.url))) {
    if (!file.endsWith('.ts')) continue;
    const body = await readFile(new URL(source + '/' + file, import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(body, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        verbatimModuleSyntax: true,
      },
    });
    await writeFile(
      new URL(file.replace(/\.ts$/, '.js'), output),
      resolveLocalImports(
        source === 'test' ? outputText.replaceAll('../src/', '../dist/') : outputText,
        source,
      ),
    );
  }
}
