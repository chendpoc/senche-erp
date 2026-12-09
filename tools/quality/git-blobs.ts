import { execFileSync } from 'node:child_process';

// A staged project contains hundreds of sources. One cat-file invocation reads
// the immutable blobs without spawning a Git process per file.
export function readTreeSources(cwd: string, tree: string, files: Set<string>) {
  const names = [...files].filter(file => /\.(?:[cm]?[jt]sx?|json|wxml)$/.test(file) &&
    !/[\r\n]/.test(file) && !/(?:^|\/)(?:node_modules|vendor|archive)\//.test(file) &&
    (!file.includes('miniprogram_npm/') || file.includes('miniprogram_npm/@senche/')));
  const contents = new Map<string, string>();
  if (!names.length) return contents;
  const bytes = execFileSync('git', ['cat-file', '--batch'], {
    cwd, input: names.map(name => tree + ':' + name + '\n').join(''), maxBuffer: 64 * 1024 * 1024,
  });
  let offset = 0;
  for (const name of names) {
    const end = bytes.indexOf(10, offset);
    const header = bytes.toString('ascii', offset, end);
    const match = /^[a-f0-9]+ blob (\d+)$/.exec(header);
    if (!match) throw new Error('Missing Git source blob: ' + name);
    const next = end + 1 + Number(match[1]);
    contents.set(name, bytes.toString('utf8', end + 1, next));
    offset = next + 1;
  }
  return contents;
}
