import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import ts from 'typescript';

export function workspaceFiles() {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { encoding: 'utf8', maxBuffer: 32 << 20 }).split('\0');
  return files.filter(file => file && !/(^|\/)(miniprogram_npm|node_modules|dist|coverage|demos|docs\/archive)\//.test(file));
}

function sourcePath(input: string) {
  const path = input.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!/\.[cm]?[jt]sx?$/.test(path)) throw new Error('请指定 JS 或 TS 源文件。');
  const matches = workspaceFiles().filter(file => path.includes('/') ? file === path : basename(file) === path);
  if (!matches.length) throw new Error('找不到工作区源码 ' + path);
  if (matches.length > 1) throw new Error('请指定完整相对路径\n' + matches.slice(0, 12).join('\n'));
  const file = matches[0];
  if (realpathSync(file) !== resolve(file)) throw new Error('不读取符号链接 ' + file);
  return file;
}

export function parseSource(file: string) {
  const options = { allowJs: true, noResolve: true, noLib: true, types: [], target: ts.ScriptTarget.Latest };
  const program = ts.createProgram([file], options, ts.createCompilerHost(options, true));
  const source = program.getSourceFile(file);
  if (!source) throw new Error('无法读取 ' + file);
  const [error] = program.getSyntacticDiagnostics(source);
  if (error) throw new Error(file + ' 语法错误 ' + ts.flattenDiagnosticMessageText(error.messageText, ' '));
  return source;
}

const selectorPattern = /^([^:]+)(?::([1-9]\d*))?$/;

export function extract(source: ts.SourceFile, selector: string) {
  const file = source.fileName;
  const [, name, at] = selector.match(selectorPattern) ?? [];
  if (!name) throw new Error('请指定函数名或 函数名:起始行。');
  const line = (pos: number) => source.getLineAndCharacterOfPosition(pos).line + 1;
  const matches: { start: number; end: number; text: string }[] = [];
  function visit(node: ts.Node) {
    if (((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.body) ||
        ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node))
          && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)))) {
      if (node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === name) {
        const part = ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent)
          && node.parent.declarations.length === 1 && ts.isVariableStatement(node.parent.parent)
          ? node.parent.parent : node;
        matches.push({ start: line(part.getStart()), end: line(part.end), text: part.getText() + '\n' });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  const selected = at ? matches.filter(match => match.start === Number(at)) : matches;
  if (selected.length !== 1) {
    const choices = matches.map(match => name + ':' + match.start).join(' ');
    throw new Error(file + (choices ? ' 请按起始行区分 ' + choices : ' 未找到函数 ' + name));
  }
  return selected[0];
}

function changes(previous: string, current: string) {
  const result = spawnSync('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv',
    '-U2', '--', previous, '-'], { input: current, encoding: 'utf8' });
  const start = result.stdout?.indexOf('@@ ');
  if (result.status !== 1 || start < 0) return current;
  const patch = result.stdout.slice(start);
  return patch.length < current.length ? patch : current;
}

export function readFunction(args: string[]) {
  const [input, selector, option, id] = args;
  if (!input || !selector || !selectorPattern.test(selector) || !(args.length === 2 || (args.length === 3 && option === '--track')
      || (args.length === 4 && option === '--since' && /^[a-zA-Z0-9]{6}$/.test(id)))) {
    process.exitCode = 2;
    return console.error('read 文件 函数名[:起始行] [--track | --since 标识]');
  }
  const file = sourcePath(input);
  const { start, end, text } = extract(parseSource(file), selector);
  const location = file + ':' + start + '-' + end;
  if (!option) return console.log(location + '\n' + text.trimEnd());
  printSnapshot(location, [file, selector], text, id);
}

export function printSnapshot(location: string, identity: string[], text: string, id?: string) {

  // Each receipt names an immutable snapshot. A concurrent reader cannot advance it.
  const prefix = join(tmpdir(), 'senche-read-');
  const key = createHash('sha256').update(JSON.stringify([process.cwd(), ...identity])).digest('hex');
  let output = text;
  if (id) {
    const previous = join(prefix + id, key);
    try {
      if (readFileSync(previous, 'utf8') === text) return console.log(location + ' 未变化 ' + id);
      output = changes(previous, text);
    } catch {
      console.error('基线不可用，返回完整函数。');
    }
  }
  const dir = mkdtempSync(prefix);
  writeFileSync(join(dir, key), text, { flag: 'wx', mode: 0o600 });
  console.log(location + ' --since ' + dir.slice(-6) + '\n' + output.trimEnd());
}
