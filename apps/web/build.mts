import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = fileURLToPath(new URL('.', import.meta.url));

export function buildWeb(output: string, compiler: string) {
  execFileSync(process.execPath, [compiler, '-p', join(webRoot, 'tsconfig.json'), '--outDir', output], {
    stdio: 'inherit',
  });
  for (const file of ['index.html', 'style.css']) {
    copyFileSync(join(webRoot, 'src', file), join(output, file));
  }
}

if (import.meta.main) {
  const resolve = createRequire(import.meta.url).resolve;
  buildWeb(join(webRoot, 'dist'), resolve('typescript/bin/tsc'));
}
