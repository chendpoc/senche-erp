import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { miniArtifacts } from '../tools/quality/mini-artifacts.ts';

const root = new URL('../', import.meta.url);
export function syncMiniPackages(check: boolean) {
  for (const [path, text] of miniArtifacts(file => readFileSync(new URL(file, root), 'utf8'))) {
    const target = new URL(path, root);
    if (check) {
      if (readFileSync(target, 'utf8') !== text) throw new Error('Regenerate ' + target.pathname + ' with pnpm build:mini-packages');
    } else {
      mkdirSync(new URL('.', target), { recursive: true });
      writeFileSync(target, text);
    }
  }
}

if (import.meta.main) syncMiniPackages(process.argv.includes('--check'));
