const server = require('./server-api');
const { pendingRequest } = require('./ui-request');

export type Availability = 'ready' | 'unsupported';
export type SupplierRiskStatus = 'normal' | 'risky' | 'blacklisted';
export type SupplierReviewStatus = 'pending' | 'approved' | 'incomplete';

export type SupplierQuery = {
  search?: string;
  creditCode?: string;
  riskStatus?: SupplierRiskStatus;
  reviewStatus?: SupplierReviewStatus;
  enabled?: boolean;
  page: number;
  pageSize: number;
};

export type Supplier = {
  id: string;
  name: string;
  creditCode: string | null;
  factoryAddress: string | null;
  contactName: string | null;
  contactPhone: string | null;
  capacity: string | null;
  endorsement: string | null;
  qualifications: string[];
  riskStatus: SupplierRiskStatus;
  reviewStatus: SupplierReviewStatus;
  enabled: boolean;
  version: number;
  sampleCount: number | null;
};

export type SupplierInput = Pick<Supplier,
  'name' | 'creditCode' | 'factoryAddress' | 'contactName' |
  'contactPhone' | 'capacity' | 'endorsement' | 'qualifications'>;

export type SupplierPage = {
  rows: Supplier[];
  page: number;
  pageSize: number;
  total: number | null;
  hasMore: boolean;
  availability: Availability;
};

export type SupplierReview = {
  id: string;
  conclusion: 'approved' | 'risky' | 'incomplete';
  note: string;
  reviewerId: string;
  reviewerName: string;
  createdAt: string;
};

export type SupplierSample = {
  id: string;
  code: string;
  productCode: string | null;
  name: string;
  status: string;
};

export type SupplierDetail = Supplier & {
  reviews: SupplierReview[];
  samples: SupplierSample[];
};

export type SupplierSummary = {
  pendingReview: number | null;
  incomplete: number | null;
  availability: Availability;
};

export type SupplierMutation = { id: string; version: number };

export type SamplePage = {
  rows: SupplierSample[];
  page: number;
  pageSize: number;
  total: null;
  hasMore: boolean;
  availability: 'ready';
};

export type LocalFile = { path: string; name: string; size: number; mime?: string };

export type SupplierFilePreview = {
  fileId: string;
  mime: string;
  bytes: number;
  url: string;
};

type Row = Record<string, unknown>;

function object(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('供应商服务返回数据异常');
  }
  return value as Row;
}

function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new Error('供应商服务返回列表异常');
  return value.map(object);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function requiredText(value: unknown): string {
  if (typeof value !== 'string') throw new Error('供应商服务返回字段异常');
  return value;
}

function riskStatus(value: unknown): SupplierRiskStatus {
  if (value === 'normal' || value === 'risky' || value === 'blacklisted') return value;
  throw new Error('供应商风险状态无法识别');
}

function reviewStatus(value: unknown): SupplierReviewStatus {
  if (value === 'pending' || value === 'approved' || value === 'incomplete') return value;
  throw new Error('供应商资质状态无法识别');
}

function sample(value: unknown): SupplierSample {
  const row = object(value);
  return {
    id: requiredText(row.id),
    code: requiredText(row.code),
    productCode: text(row.productCode),
    name: requiredText(row.name),
    status: requiredText(row.status),
  };
}

function review(value: unknown): SupplierReview {
  const row = object(value);
  if (row.conclusion !== 'approved' && row.conclusion !== 'risky' && row.conclusion !== 'incomplete') {
    throw new Error('供应商审核记录无法识别');
  }
  return {
    id: requiredText(row.id),
    conclusion: row.conclusion,
    note: typeof row.note === 'string' ? row.note : '',
    reviewerId: requiredText(row.reviewerId),
    reviewerName: typeof row.reviewerName === 'string' ? row.reviewerName : '',
    createdAt: requiredText(row.createdAt),
  };
}

function supplier(value: unknown, listProjection = false): Supplier {
  const row = object(value);
  if (typeof row.enabled !== 'boolean' || typeof row.version !== 'number') {
    throw new Error('供应商服务返回状态异常');
  }
  return {
    id: requiredText(row.id),
    name: requiredText(row.name),
    creditCode: text(row.creditCode),
    factoryAddress: text(row.factoryAddress),
    contactName: text(row.contactName),
    contactPhone: listProjection ? null : text(row.contactPhone),
    capacity: text(row.capacity),
    endorsement: text(row.endorsement),
    qualifications: Array.isArray(row.qualifications)
      ? row.qualifications.filter((item): item is string => typeof item === 'string')
      : [],
    riskStatus: riskStatus(row.riskStatus),
    reviewStatus: reviewStatus(row.reviewStatus),
    enabled: row.enabled,
    version: row.version,
    sampleCount: !listProjection && typeof row.sampleCount === 'number' && Number.isFinite(row.sampleCount)
      ? row.sampleCount
      : null,
  };
}

function mutation(value: unknown): SupplierMutation {
  const row = object(value);
  if (typeof row.version !== 'number') throw new Error('供应商写入结果异常');
  return { id: requiredText(row.id), version: row.version };
}

export async function listSelectableSuppliers() {
  const result = object(await server.call('master/suppliers/lookup'));
  return rows(result.rows).map(row => ({
    id: requiredText(row.id),
    name: requiredText(row.name),
    riskStatus: riskStatus(row.riskStatus),
  }));
}

export async function listSuppliers(query: SupplierQuery): Promise<SupplierPage> {
  const input: Row = { page: query.page, pageSize: query.pageSize };
  if (query.search?.trim()) input.search = query.search.trim();
  if (query.creditCode?.trim()) input.creditCode = query.creditCode.trim();
  if (query.riskStatus) input.riskStatus = query.riskStatus;
  if (query.reviewStatus) input.reviewStatus = query.reviewStatus;
  if (query.enabled !== undefined) input.enabled = query.enabled;
  const result = object(await server.callAction('master.suppliers.list', [input]));
  return {
    rows: rows(result.rows).map(row => supplier(row, true)),
    page: typeof result.page === 'number' ? result.page : query.page,
    pageSize: typeof result.pageSize === 'number' ? result.pageSize : query.pageSize,
    total: null,
    hasMore: result.hasMore === true,
    availability: 'ready',
  };
}

export async function getSupplier(id: string): Promise<SupplierDetail> {
  const result = object(await server.callAction('master.suppliers.get', [{ id }]));
  return {
    ...supplier(result),
    reviews: Array.isArray(result.reviews) ? result.reviews.map(review) : [],
    samples: Array.isArray(result.samples) ? result.samples.map(sample) : [],
  };
}

export function getSupplierSummary(): Promise<SupplierSummary> {
  return Promise.resolve({ pendingReview: null, incomplete: null, availability: 'unsupported' });
}

export function createSupplier(_input: SupplierInput, _requestId: string): Promise<SupplierMutation> {
  return pendingRequest('供应商新建（联系电话存储）');
}

export function updateSupplier(
  _id: string,
  _input: SupplierInput,
  _version: number,
  _requestId: string,
): Promise<SupplierMutation> {
  return pendingRequest('供应商编辑（联系电话存储）');
}

export async function reviewSupplier(
  id: string,
  input: { conclusion: 'approved' | 'risky' | 'incomplete'; note: string; version: number },
  requestId: string,
): Promise<SupplierMutation> {
  const note = input.note.trim();
  if (input.conclusion !== 'approved' && !note) {
    throw Object.assign(new Error('标记风险或资质不全时必须填写说明'), {
      code: 'INVALID_ARGUMENT',
      status: 400,
    });
  }
  const result = await server.callAction('master.suppliers.review', [{
    id,
    conclusion: input.conclusion,
    note,
    version: input.version,
  }, requestId]);
  return mutation(result);
}

export async function setSupplierEnabled(
  id: string,
  enabled: boolean,
  version: number,
  requestId: string,
): Promise<SupplierMutation> {
  const result = await server.callAction('master.suppliers.update', [{ id, enabled, version }, requestId]);
  return mutation(result);
}

export async function listSupplierSamples(
  supplierId: string,
  query: { page: number; pageSize: number },
): Promise<SamplePage> {
  const result = object(await server.callAction('samples.list', [{
    supplierId,
    page: query.page,
    pageSize: query.pageSize,
  }]));
  const items = rows(result.rows).map(sample);
  return {
    rows: items,
    page: typeof result.page === 'number' ? result.page : query.page,
    pageSize: typeof result.pageSize === 'number' ? result.pageSize : query.pageSize,
    total: null,
    hasMore: typeof result.hasMore === 'boolean' ? result.hasMore : items.length === query.pageSize,
    availability: 'ready',
  };
}

export function uploadSupplierQualification(_file: LocalFile, _requestId: string): Promise<{ fileId: string }> {
  return pendingRequest('供应商资质上传');
}

export function downloadSupplierQualification(_fileId: string): Promise<SupplierFilePreview> {
  return pendingRequest('供应商资质下载');
}
