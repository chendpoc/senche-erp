import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { extract, parseSource, workspaceFiles } from './context-read.ts';
import { checkPath } from './context-trace.ts';

// A symbol selects a whole function. Literal boundaries must each match exactly once.
type Slice = [file: string, symbol: string] | [file: string, from: string, through: string];
type Scenario = {
  name: string;
  summary: string;
  implementation: Slice[];
  test: [file: string, title: string];
  debug: Slice[];
};

const scenarios: Scenario[] = [
  {
    name: '审核',
    summary: '档案审核摘要。资质与风险分开显示，报价 0 有效，两种 BOM 任一即可。结论另读 decisions。',
    implementation: [['packages/utils/src/dossier.ts', 'reviewSummary']],
    test: ['tests/dossier-contract.test.ts', 'distinguishes missing reviews, zero prices and either BOM'],
    debug: [
      ['apps/miniprogram/components/dossier/index.ts', "const reviews = ['qa', 'bid']", 'status: r.decisions[key]'],
      ['apps/web/src/admin/components/dossier-detail.ts', "r.decisions[item]||'待审核'", '{{reviewSummary(item,r.values)}}' ],
      ['packages/database/src/sql/109_sample_dossier.sql', "ELSIF (op IN ('qa','bid')", 'd.decisions:=d.decisions||jsonb_build_object(op,val)'],
    ],
  },
  {
    name: '库存',
    summary: '分架现存量。显式空数组不回退，缺少分组才查 stored 单元，过滤非正数及其他货架。',
    implementation: [['apps/miniprogram/services/shelf-stock.ts', 'shelfStock']],
    test: ['tests/shelf-stock.test.ts', 'shelf results use visible current quantities, not last receipt location'],
    debug: [
      ['apps/miniprogram/pages/shelves/index.ts', 'refresh'],
      ['packages/database/src/sql/052_receipt_commands.sql', "'currentStockQuantity',(SELECT count(*)", 'GROUP BY u.shelf_id) stock)'],
    ],
  },
  {
    name: '权限',
    summary: '样品 XLSX 导出。旧引擎校验当前成员和显式授权，预览凭证还绑定范围。小程序原生台账另查台账。',
    implementation: [['packages/database/src/export/index.ts', 'run']],
    test: ['tests/sample-xlsx.test.ts', 'export requires an explicit live administrative grant for the confirmed account and warehouse'],
    debug: [
      ['packages/database/src/bff.ts', 'register(permissionCode.sampleExportXlsx', 'register(permissionCode.sampleExportXlsx'],
      ['packages/database/src/bff.ts', 'const permission = await actionPermission(tx, action, args)', 'const scope = await resolveDataScope(tx, actor, permission)'],
      ['packages/database/src/gateway.ts', 'const users = object(presented.state).users', "user.sampleExport = access.permissions.includes('sample:export:xlsx')"],
      ['packages/database/src/db/sample-scope.ts', "m.id <> 'sample:export:xlsx'", "m.id <> 'sample:export:xlsx'"],
    ],
  },
  {
    name: '台账',
    summary: '小程序筛选台账。预览返回 revision，下载按原筛选重新查询，版本不符拒绝，另查行数和文件大小限制。',
    implementation: [['packages/database/src/shared-mini-stage.ts', "if (event.action === 'excel.ledgerPreview'", "base64: file.toString('base64'), count: total, revision"]],
    test: ['tests/shared-mini-stage.test.ts', 'mini ledger previews and exports the same server-side filters and rejects a stale revision'],
    debug: [
      ['apps/miniprogram/pages/sample-export/index.ts', 'previewRows'],
      ['apps/miniprogram/pages/sample-export/index.ts', 'download'],
      ['apps/miniprogram/services/warehouse-api.js', 'exportSamplesXlsx'],
      ['apps/miniprogram/services/warehouse-api.js', 'previewSampleExport: query', 'previewSampleExport: query'],
      ['packages/database/src/shared-mini-stage.ts', 'const ledgerDownload =', 'const miniLedgerMaxBytes ='],
      ['packages/database/src/shared-sql/122_mini_ledger_filters.sql', 'cap constant integer', 'cap constant integer'],
      ['packages/database/src/shared-sql/122_mini_ledger_filters.sql', 'revision:=encode(', "RETURN jsonb_build_object('total',match_total"],
      ['apps/miniprogram/services/server-api.ts', "if (method === 'GET' && (pathname === 'excel/ledger-preview'", "result('excel.ledgerWorkbook', { query"],
      ['packages/database/src/shared-sql/131_mini_submit_scope.sql', "IF operation IN ('excel.ledger','excel.ledgerOptions','excel.miniLedger')", 'RETURN senche.stage_mini_ledger_v1'],
    ],
  },
];

export function taskTests(name: string) {
  const item = scenario(name);
  if (item) return [item.test[0]];
  if (name === '签收重试' || name === '入库重试') return ['tests/receipt-sheet.test.ts', 'tests/shared-mini-stage.test.ts'];
  return [];
}

export function scenario(name: string) {
  return scenarios.find(item => item.name === name);
}

function testRange(source: ts.SourceFile, title: string) {
  const hits: ts.CallExpression[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'test') {
      const arg = node.arguments[0];
      const text = arg && ts.isBinaryExpression(arg) && arg.operatorToken.kind === ts.SyntaxKind.PlusToken ? arg.right : arg;
      if (text && ts.isStringLiteral(text) && text.text.trim() === title) hits.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (hits.length !== 1) throw new Error('待核验 ' + source.fileName + ' ' + title + ' 命中 ' + hits.length + ' 处');
  const line = (pos: number) => source.getLineAndCharacterOfPosition(pos).line + 1;
  return { start: line(hits[0].getStart(source)), end: line(hits[0].end) };
}

export function resolveScenario(item: Scenario, kind: string) {
  const paths = new Set(workspaceFiles());
  const files = new Set<string>();
  const lines = ['本地索引 · ' + item.summary, '待核验：线上版本、环境分派和后续迁移。'];
  const body: string[] = [];
  const sources = new Map<string, ReturnType<typeof parseSource> | string>();
  const pieces = [...item.implementation, item.test];
  if (kind !== '--fix') pieces.push(...item.debug);
  for (const [file, from, through] of pieces) {
    checkPath(file, paths);
    const source = sources.get(file) ?? (file.endsWith('.sql') ? readFileSync(file, 'utf8') : parseSource(file));
    sources.set(file, source);
    const rows = (typeof source === 'string' ? source : source.text).split('\n');
    function locate(fragment: string) {
      const hits = rows.flatMap((row, i) => row.includes(fragment) ? [i + 1] : []);
      if (hits.length !== 1) throw new Error('待核验 ' + file + ' ' + fragment + ' 命中 ' + hits.length + ' 处');
      return hits[0];
    }
    const { start, end } = through === undefined && typeof source !== 'string'
      ? (file === item.test[0] ? testRange(source, from) : extract(source, from)) : { start: locate(from), end: locate(through ?? from) };
    if (end < start) throw new Error('待核验 片段顺序变化 ' + file);
    const location = file + ':' + start + '-' + end;
    files.add(file);
    if (kind === '--review' || kind === 'trace' || (kind === '--dev' && file !== item.test[0] && !item.implementation.some(s => s[0] === file)))
      lines.push(location);
    else body.push(location, ...rows.slice(start - 1, end).map((row, i) => (start + i) + ' ' + row));
  }
  return { files: [...files], lines, body };
}
