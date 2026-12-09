import type { ESLint } from 'eslint';

type Read = (file: string) => string;

export function scriptGroups(scripts: string[], read: Read, entries: Record<string, string[]>) {
  const checked = new Set(scripts);
  const groups: string[][] = [];
  for (const names of Object.values(entries)) {
    const files = names.map(name => 'apps/web/src/' + name + '.ts');
    for (const file of files) {
      if (!checked.delete(file)) throw new Error('Missing or repeated browser source: ' + file);
    }
    groups.push(files);
  }
  groups.push(...[...checked].map(file => [file]));
  return groups.filter(files => files.length > 0).map(files => {
    let next = 1;
    const parts = files.map(file => {
      const content = read(file);
      const first = next;
      next += content.split('\n').length;
      return { file, content, first, messages: [] as string[] };
    });
    return parts;
  });
}

// Each classic-script output shares one lexical scope. Attribute lint diagnostics
// to the original file so the preexisting per-file debt checks stay effective.
export async function lintGroup(eslint: ESLint, parts: ReturnType<typeof scriptGroups>[number]) {
  const [result] = await eslint.lintText(parts.map(part => part.content).join('\n'), { filePath: parts[0].file });
  const descending = [...parts].reverse();
  for (const { line = 1, column = 1, message, ruleId } of result.messages) {
    const part = descending.find(item => item.first <= line) ?? parts[0];
    part.messages.push(`${line - part.first + 1}:${column} ${message}${ruleId ? ` (${ruleId})` : ''}`);
  }
}
