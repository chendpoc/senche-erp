const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
type ExcelLibrary = typeof import('../../../tools/node_modules/exceljs');
type Engine = {
  CASE_INSENSITIVE: number;
  compile(pattern: string, flags: number): { matcher(value: string): { find(): boolean } };
};
type Scope = { id: string; memberId: string; accountId: string };
type Member = { id: string; name: string; role?: string; active?: boolean; sampleExport?: boolean };
type Category = { id: string; path: string[] };
type Sample = {
  id: string;
  code: string;
  name: string;
  category: string[];
  status: string;
  statusLabel: string;
  ownerId: string;
  ownerName: string;
  supplier: string;
  brand: string;
  createdAt: string;
  deleted?: boolean;
  deliveryMode?: 'courier' | 'onsite';
  onsiteProgress?: {
    phase: 'awaitingReceipt' | 'awaitingStock' | 'needsReview' | 'stocked';
    label: string;
    receivedQuantity: number | null;
    stockedQuantity: number;
    currentStockQuantity: number;
  };
  units: { status: string; shelfId: string; shelfName: string }[];
  arrivalSummary: Record<string, number | null>;
};
type Snapshot = {
  user: Member;
  users: Member[];
  samples: Sample[];
  shelves: { id: string; name: string }[];
  categoryNodes: Category[];
};
type Query = {
  scope: string;
  sampleId: string;
  categoryId: string;
  statuses: string[];
  ownerIds: string[];
  shelfIds: string[];
  from: string;
  until: string;
  mode: string;
  field: string;
  search: string;
};
type Journal = {
  digest: string;
  revision: number;
  count: number;
  bytes: number;
  generatedAt: number;
  memberId: string;
  workspaceId: string;
  requestDigest: string;
  state: string;
};
type Options = {
  action: string;
  warehouseName?: string;
  args: unknown[];
  scope: Scope;
  revision: number;
  snapshot: Snapshot;
  secret: string;
  journal: {
    read(key: string): Promise<Journal | null>;
    insert(key: string, row: Journal): Promise<Journal>;
  };
  current(): Promise<boolean>;
  clock?: () => number;
  excel?: ExcelLibrary;
  engine?: Engine;
};

const HEADERS = [
  '样品编号',
  '样品名称',
  '一级分类',
  '二级分类',
  '状态',
  '负责人',
  '厂家',
  '创建时间',
  '在库货架',
  '申报数量',
  '实际到货',
  '结案短少',
  '尚未补足',
  '多到待处置',
  '可用库存',
];
const QUANTITIES = [
  'declaredQty',
  'actualArrivalQty',
  'closedShortageQty',
  'unfilledQty',
  'excessPendingQty',
  'availableQty',
];
const STATUS_LABELS: Record<string, string> = {
  pending: '待寄出', transit: '运输中', stored: '核收结算', onsite: '现场提报 · 未入库',
  onsiteAll: '全部现场批次', awaitingReceipt: '待管理员收样', awaitingStock: '已收样，未入库',
  needsReview: '待核对', stocked: '现场已入库',
};
const validStatuses = new Set(Object.keys(STATUS_LABELS));
function matchesStatus(sample: Sample, status: string) {
  if (status === 'onsiteAll') return sample.deliveryMode === 'onsite' || Boolean(sample.onsiteProgress) || sample.status === 'onsite';
  if (status === 'awaitingReceipt') return sample.onsiteProgress ? sample.onsiteProgress.phase === status : sample.status === 'onsite';
  return sample.status === status || sample.onsiteProgress?.phase === status;
}
const sampleStatusLabel = (sample: Sample) => sample.onsiteProgress?.label || sample.statusLabel;
const LIMIT = 500;
const BYTES = 512 * 1024;
const TTL = 5 * 60_000;
const COLUMN_VERSION = 1;
const ONSITE_COLUMN_VERSION = 2;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) fail('EXPORT_QUERY', message);
}
function short(input: unknown, max: number) {
  if (input === undefined) return '';
  check(typeof input === 'string' && input.length <= max, '筛选字段类型或长度无效');
  return input.trim();
}
function multiple(input: unknown, valid: Set<string>) {
  if (input === undefined) return [];
  check(
    Array.isArray(input) && input.length <= 100 && input.every((v) => typeof v === 'string' && valid.has(v)),
    '筛选选项已失效，请重新选择'
  );
  return [...new Set<string>(input)].sort();
}
function day(value: string) {
  if (!value) return '';
  check(/^\d{4}-\d{2}-\d{2}$/.test(value), '请输入有效日期');
  const date = new Date(value + 'T00:00:00Z');
  check(Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value, '请输入有效日期');
  return value;
}
function choiceNames(items: { id: string; name: string }[]) {
  const groups = new Map<string, string[]>();
  for (const { id, name } of items) {
    const group = groups.get(name) || [];
    group.push(id);
    groups.set(name, group);
  }
  for (const group of groups.values()) group.sort(cmp);
  return items.map(({ id, name }) => {
    const group = groups.get(name)!;
    return { id, name: group.length === 1 ? name : name + '（同名 ' + (group.indexOf(id) + 1) + '）' };
  });
}
function filterOptions(s: Snapshot) {
  return { owners: choiceNames(s.users), shelves: choiceNames(s.shelves) };
}
function normalize(value: unknown, s: Snapshot): Query {
  check(value && typeof value === 'object' && !Array.isArray(value), '导出条件无效');
  const v = value as Record<string, unknown>;
  const allowed = [
    'scope',
    'sampleId',
    'categoryId',
    'statuses',
    'ownerIds',
    'shelfIds',
    'from',
    'until',
    'mode',
    'field',
    'search',
  ];
  check(
    Object.keys(v).every((k) => allowed.includes(k)),
    '不支持该筛选字段'
  );
  const q = {
    scope: short(v.scope, 10),
    sampleId: short(v.sampleId, 128),
    categoryId: short(v.categoryId, 512),
    statuses: multiple(v.statuses, validStatuses),
    ownerIds: multiple(v.ownerIds, new Set(s.users.map((u) => u.id))),
    shelfIds: multiple(v.shelfIds, new Set(s.shelves.map((v) => v.id))),
    from: day(short(v.from, 10)),
    until: day(short(v.until, 10)),
    mode: short(v.mode, 10) || 'text',
    field: short(v.field, 12) || 'name',
    search: short(v.search, 128),
  };
  check(
    ['single', 'filtered', 'all'].includes(q.scope) && (q.scope === 'single') === Boolean(q.sampleId),
    '请选择有效的导出范围'
  );
  check(!q.from || !q.until || q.from <= q.until, '结束日期应等于或晚于开始日期');
  check(
    ['pattern', 'text'].includes(q.mode) && ['name', 'code', 'supplier'].includes(q.field),
    '搜索模式或字段无效'
  );
  check(!q.categoryId || s.categoryNodes.some((c) => c.id === q.categoryId), '分类已失效，请重新选择');
  const hasFilter = Boolean(
    q.categoryId ||
    q.statuses.length ||
    q.ownerIds.length ||
    q.shelfIds.length ||
    q.from ||
    q.until ||
    q.search
  );
  check((q.scope === 'filtered') === hasFilter, '请添加筛选条件，或明确选择全部活动样品');
  if (q.mode === 'pattern') check(Boolean(q.search), '请输入要匹配的表达式');
  return q;
}
function filterSamples(s: Snapshot, q: Query, engine: Engine) {
  const path = s.categoryNodes.find((c) => c.id === q.categoryId)?.path;
  const needle = q.search.toLowerCase();
  let test: (s: Sample) => boolean;
  if (q.mode === 'pattern') {
    try {
      const rx = engine.compile(q.search, engine.CASE_INSENSITIVE);
      const field = q.field as 'name' | 'code' | 'supplier';
      test = (row) => rx.matcher(String(row[field] || '')).find();
    } catch {
      fail('EXPORT_QUERY', '表达式无效或含不支持的语法');
    }
  } else
    test = (row) =>
      !needle ||
      [row.name, row.code, row.brand, row.supplier].some((v) =>
        String(v || '')
          .toLowerCase()
          .includes(needle)
      );
  const rows = s.samples.filter(
    (r) =>
      !r.deleted &&
      (!q.sampleId || r.id === q.sampleId) &&
      (!path || path.every((p, i) => r.category[i] === p)) &&
      (!q.statuses.length || q.statuses.some(status => matchesStatus(r, status))) &&
      (!q.ownerIds.length || q.ownerIds.includes(r.ownerId)) &&
      (!q.shelfIds.length ||
        r.units.some((unit) => unit.status === 'stored' && q.shelfIds.includes(unit.shelfId))) &&
      (!q.from || wallDate(r.createdAt).toISOString().slice(0, 10) >= q.from) &&
      (!q.until || wallDate(r.createdAt).toISOString().slice(0, 10) <= q.until) &&
      test(r)
  );
  return [...new Map(rows.map((r) => [r.id, r])).values()].sort(
    (a, b) =>
      wallDate(b.createdAt).getTime() - wallDate(a.createdAt).getTime() ||
      cmp(a.code, b.code) ||
      cmp(a.id, b.id)
  );
}
function labels(s: Snapshot, q: Query) {
  const fields: Record<string, string> = { name: '样品名称', code: '样品编号', supplier: '厂家' };
  const entries: [string, string][] = [
    ['范围', q.scope === 'single' ? '单条样品' : q.scope === 'all' ? '全部活动样品' : '组合筛选'],
  ];
  if (q.sampleId) entries.push(['样品编号', s.samples.find((r) => r.id === q.sampleId)?.code || '']);
  if (q.categoryId)
    entries.push(['分类', s.categoryNodes.find((c) => c.id === q.categoryId)!.path.join(' / ')]);
  if (q.statuses.length) entries.push(['状态', q.statuses.map((v) => STATUS_LABELS[v]).join('、')]);
  const choices = filterOptions(s);
  if (q.ownerIds.length)
    entries.push([
      '负责人',
      q.ownerIds.map((id) => choices.owners.find((u) => u.id === id)!.name).join('、'),
    ]);
  if (q.shelfIds.length)
    entries.push([
      '在库货架',
      q.shelfIds.map((id) => choices.shelves.find((v) => v.id === id)!.name).join('、'),
    ]);
  if (q.from || q.until)
    entries.push(['创建日期（北京时间）', (q.from || '不限') + ' 至 ' + (q.until || '不限')]);
  if (q.search)
    entries.push(
      ['搜索模式', q.mode === 'pattern' ? '模式匹配 · ' + fields[q.field] : '文字包含'],
      ['搜索内容', q.search]
    );
  return entries;
}
function wallDate(text: string) {
  // Stored warehouse timestamps are Beijing wall-clock values. ISO timestamps with an explicit
  // timezone are converted before deriving the Excel date or comparing inclusive calendar days.
  const normalized = text.replace(' ', 'T');
  const hasZone = /(Z|[+-]\d{2}:\d{2})$/i.test(normalized);
  const value = new Date(hasZone ? Date.parse(normalized) + 8 * 3600000 : Date.parse(normalized + 'Z'));
  if (!Number.isFinite(value.getTime())) fail('EXPORT_DATA', '样品创建时间无效，请核对原档案');
  return value;
}
async function workbook(
  excel: ExcelLibrary,
  rows: Sample[],
  conditions: [string, string][],
  revision: number,
  at: number,
  onsiteColumns: boolean,
  warehouseName = '样品仓储'
) {
  const w = new excel.Workbook();
  w.creator = '样品仓储';
  w.created = new Date(at);
  w.modified = new Date(at);
  const sheet = w.addWorksheet('样品明细', { views: [{ state: 'frozen', ySplit: 1 }] });
  const headers = onsiteColumns ? [...HEADERS, '累计入库'] : HEADERS;
  sheet.addRow(headers);
  for (const r of rows) {
    const shelves = [
      ...new Set(
        r.units
          .filter((u) => u.status === 'stored')
          .map((u) => u.shelfName)
          .filter(Boolean)
      ),
    ].sort(cmp);
    const progress = r.onsiteProgress;
    const nums = QUANTITIES.map((k) => {
      if (progress && k === 'actualArrivalQty' && progress.receivedQuantity === null) return null;
      const n = progress && k === 'actualArrivalQty' ? progress.receivedQuantity
        : progress && k === 'availableQty' ? progress.currentStockQuantity : r.arrivalSummary[k];
      if (n === null && ['closedShortageQty', 'unfilledQty'].includes(k)) return null;
      if (!Number.isSafeInteger(n) || Number(n) < 0) fail('EXPORT_DATA', '样品数量不完整，请核对库存');
      return n;
    });
    if (onsiteColumns) {
      const stocked = progress ? progress.stockedQuantity : null;
      if (stocked !== null && (!Number.isSafeInteger(stocked) || stocked < 0)) fail('EXPORT_DATA', '样品数量不完整，请核对库存');
      nums.push(stocked);
    }
    sheet.addRow([
      r.code,
      r.name,
      r.category[0] || '',
      r.category.slice(1).join(' / '),
      sampleStatusLabel(r),
      r.ownerName,
      r.supplier,
      wallDate(r.createdAt),
      shelves.join('、'),
      ...nums,
    ]);
  }
  sheet.autoFilter = { from: 'A1', to: { row: rows.length + 1, column: headers.length } };
  sheet.getColumn(8).numFmt = 'yyyy-mm-dd hh:mm:ss';
  [22, 30, 18, 26, 14, 16, 26, 22, 24, 12, 12, 12, 12, 14, 12].forEach((width, i) => {
    sheet.getColumn(i + 1).width = width;
  });
  if (onsiteColumns) sheet.getColumn(headers.length).width = 12;
  const params = w.addWorksheet('导出条件');
  params.addRows([
    ['项目', '值'],
    ['仓库', warehouseName],
    ['导出时间（北京时间）', new Date(at + 8 * 3600000)],
    ['数据版本', revision],
    ['明细行数', rows.length],
    ...conditions,
  ]);
  params.getCell('B3').numFmt = 'yyyy-mm-dd hh:mm:ss';
  params.getColumn(1).width = 25;
  params.getColumn(2).width = 55;
  for (const s of [sheet, params]) {
    const h = s.getRow(1);
    h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF165DAB' } };
  }
  const bytes = Buffer.from(await w.xlsx.writeBuffer());
  if (bytes.length > BYTES) fail('EXPORT_LIMIT', '文件超过试点限额，请缩小筛选范围');
  return bytes;
}
function sameToken(expected: string, actual: unknown) {
  return (
    typeof actual === 'string' &&
    /^[a-f0-9]{64}$/.test(actual) &&
    timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'))
  );
}
async function run(o: Options) {
  const user = o.snapshot.user;
  if (
    user?.active !== true ||
    user.role !== 'admin' ||
    user.sampleExport !== true ||
    o.scope.memberId !== user.id
  )
    fail('EXPORT_ACCESS', '当前成员没有样品导出授权');
  if (!o.secret || !o.journal) fail('EXPORT_SETUP', '导出服务尚未配置');
  const engine = o.engine || require('./re2.cjs').RE2JS;
  const q = normalize(o.args[0], o.snapshot);
  const rows = filterSamples(o.snapshot, q, engine);
  const onsiteColumns = rows.some(row => row.onsiteProgress);
  const digest = hash(JSON.stringify([onsiteColumns ? ONSITE_COLUMN_VERSION : COLUMN_VERSION, o.scope, o.revision, q]));
  const sign = (expires: number) =>
    createHmac('sha256', o.secret)
      .update('warehouse-export-v1:' + digest + ':' + expires)
      .digest('hex');
  const now = o.clock || Date.now;
  const conditions = labels(o.snapshot, q);
  if (o.action === 'previewSampleExport') {
    const expires = now() + TTL;
    return {
      total: rows.length,
      preview: rows.slice(0, 10).map((r) => ({ code: r.code, name: r.name, status: sampleStatusLabel(r) })),
      conditions,
      revision: o.revision,
      previewToken: String(expires) + '.' + sign(expires),
      limit: LIMIT,
    };
  }
  const token = o.args[1],
    requestId = o.args[2];
  const parsed = typeof token === 'string' && /^(\d{13})\.([a-f0-9]{64})$/.exec(token);
  if (!parsed || Number(parsed[1]) <= now() || !sameToken(sign(Number(parsed[1])), parsed[2]))
    fail('EXPORT_STALE', '数据或条件已变化，或预览已过期，请重新预览');
  check(typeof requestId === 'string' && /^export-[a-z0-9-]{12,80}$/.test(requestId), '导出请求编号无效');
  if (!rows.length || rows.length > LIMIT)
    fail('EXPORT_LIMIT', rows.length ? '结果超过 500 行，请缩小范围' : '没有可导出的样品');
  const key = 'xlsx-' + hash(JSON.stringify([o.scope, requestId])).slice(0, 48);
  const match = (record: Journal | null) => {
    if (record && record.digest !== digest) fail('EXPORT_CONFLICT', '相同编号已用于其他导出，请重新预览');
  };
  const prior = await o.journal.read(key);
  match(prior);
  const excel = o.excel || require('./exceljs.cjs');
  const at = prior?.generatedAt || now();
  let bytes = await workbook(excel, rows, conditions, o.revision, at, onsiteColumns, o.warehouseName);
  const fresh = async () => {
    if (now() >= Number(parsed[1]) || !(await o.current()))
      fail('EXPORT_STALE', '权限、仓库版本或预览已变化，请重新预览');
  };
  await fresh();
  const record =
    prior ||
    (await o.journal.insert(key, {
      digest,
      memberId: user.id,
      workspaceId: o.scope.id,
      requestDigest: hash(requestId),
      revision: o.revision,
      count: rows.length,
      bytes: bytes.length,
      generatedAt: at,
      state: 'generated',
    }));
  match(record);
  if (record.generatedAt !== at)
    bytes = await workbook(excel, rows, conditions, o.revision, record.generatedAt, onsiteColumns, o.warehouseName);
  await fresh();
  return {
    base64: bytes.toString('base64'),
    bytes: bytes.length,
    count: rows.length,
    revision: o.revision,
    fileName:
      '样品台账_' +
      new Date(record.generatedAt + 8 * 3600000).toISOString().slice(0, 19).replace(/[-:T]/g, '') +
      '.xlsx',
  };
}
module.exports = { run, filterOptions };
