import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';

const webRoot = fileURLToPath(new URL('.', import.meta.url));

export async function buildWeb(output: string, compiler: string) {
  execFileSync(process.execPath, [compiler, '-p', join(webRoot, 'tsconfig.json'), '--noEmit'], {
    stdio: 'inherit',
  });
  await viteBuild({
    configFile: join(webRoot, 'vite.config.ts'),
    build: { outDir: output, emptyOutDir: true },
  });
  mkdirSync(output, { recursive: true });
  copyFileSync(join(webRoot, 'src/admin.css'), join(output, 'admin.css'));
  copyFileSync(
    createRequire(import.meta.url).resolve('ant-design-vue/dist/reset.css'),
    join(output, 'antd.css'),
  );
}

if (import.meta.main) {
  const resolve = createRequire(import.meta.url).resolve;
  await buildWeb(join(webRoot, 'dist'), resolve('typescript/bin/tsc'));
}
