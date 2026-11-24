import wxml from '@tofrankie/prettier-plugin-wxml';
import { parseHtml, type ParseLocation } from 'angular-html-parser';
import * as prettier from 'prettier';

export function parseTemplate(source: string) {
  return parseHtml(source, { canSelfClose: true }).rootNodes;
}

export async function checkTemplate(source: string, file: string): Promise<string[]> {
  if (/<!--\s*prettier-ignore\b/.test(source)) return ['不允许 prettier-ignore。'];
  try {
    // Check WXML expressions with the WXML parser. Reprinting mixed content can change text.
    const options = {
      filepath: file,
      plugins: [wxml],
      parser: 'wxml',
      wxmlStrict: true,
      wxmlFormat: false,
    } satisfies prettier.Options & { wxmlStrict: boolean; wxmlFormat: boolean };
    await prettier.format(source, options);
  } catch (error) {
    return [`WXML 无法解析: ${error instanceof Error ? error.message : String(error)}`];
  }

  const messages: string[] = [];
  const indentation = (location: ParseLocation) => {
    const prefix = source.slice(location.offset - location.col, location.offset);
    return /^[ \t]*$/.test(prefix) ? prefix : null;
  };
  const report = (location: ParseLocation, message: string) => messages.push(`${location.line + 1}:${location.col + 1} ${message}`);

  function visit(nodes: ReturnType<typeof parseTemplate>, depth: number) {
    for (const element of nodes) {
      if (element.kind !== 'element') continue;
      const start = element.startSourceSpan.start;
      const indent = indentation(start);
      if (indent !== null && indent !== '  '.repeat(depth)) {
        report(start, 'WXML 标签需要按嵌套层级使用两空格缩进。');
      }
      const attributes = [...element.attrs, ...element.directives]
        .sort((a, b) => a.sourceSpan.start.offset - b.sourceSpan.start.offset);
      let lastLine = start.line;
      for (const attribute of attributes) {
        const { start: location, end } = attribute.sourceSpan;
        if (attributes.length > 1 &&
            (location.line <= lastLine || indentation(location) !== '  '.repeat(depth + 1))) {
          report(location, 'WXML 多属性标签需要逐属性换行，并比标签多缩进两空格。');
        }
        lastLine = end.line;
      }
      if (element.name !== 'wxs') visit(element.children, depth + 1);
      const close = element.endSourceSpan?.start;
      if (close && !element.isSelfClosing && indentation(close) !== null &&
          indentation(close) !== '  '.repeat(depth)) {
        report(close, 'WXML 闭合标签需要与起始标签使用相同缩进。');
      }
    }
  }
  visit(parseTemplate(source), 0);
  return messages;
}
