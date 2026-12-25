const { toPageErrorMessage } = require('../../services/ui-request');
import type { SupplierDetail, SupplierInput, SupplierReview, SupplierSample } from '../../services/supplier-api';

export type AuditConclusion = 'approved' | 'risky' | 'incomplete';
export type EditorField = 'name' | 'creditCode' | 'factoryAddress' | 'contactName' | 'contactPhone' | 'capacity' | 'endorsement';
export type EditorForm = Record<EditorField, string>;
export type EditorErrors = { name: string; creditCode: string; contactName: string; contactPhone: string };
export type ReviewView = SupplierReview & { conclusionLabel: string };
export type DetailView = Omit<SupplierDetail, 'reviews'> & {
  reviews: ReviewView[];
  riskLabel: string;
  riskClass: string;
  reviewLabel: string;
  reviewClass: string;
  enabledLabel: string;
  enabledClass: string;
  canViewSamples: boolean;
};
export type FieldEvent = { currentTarget: { dataset: { field: EditorField } }; detail: { value: string } };
export type ValueEvent = { currentTarget: { dataset: { value: string } } };
export type FileEvent = { currentTarget: { dataset: { fileId: string } } };
export type SampleEvent = { currentTarget: { dataset: { id: string } } };
export type Attempt = { fingerprint: string; requestId: string };

const conclusionLabels = { approved: '通过', risky: '标记风险', incomplete: '资质不全' };
const riskLabels = { normal: '风险正常', risky: '风险', blacklisted: '黑名单' };
const reviewLabels = { pending: '资质待审核', approved: '资质已通过', incomplete: '资质不全' };

export function emptyEditorForm(): EditorForm {
  return {
    name: '',
    creditCode: '',
    factoryAddress: '',
    contactName: '',
    contactPhone: '',
    capacity: '',
    endorsement: '',
  };
}

export function emptyEditorErrors(): EditorErrors {
  return { name: '', creditCode: '', contactName: '', contactPhone: '' };
}

export function createDetailData() {
  return {
    visible: false,
    allowed: false,
    loading: true,
    busy: false,
    supplierId: '',
    mode: 'view',
    isEditor: false,
    navigationTitle: '供应商档案',
    detail: null as DetailView | null,
    form: emptyEditorForm(),
    errors: emptyEditorErrors(),
    formError: '',
    error: '',
    auditVisible: false,
    auditConclusion: 'approved' as AuditConclusion,
    auditNote: '',
    auditError: '',
    enabledDialog: false,
    enabledError: '',
    qualificationError: '',
    samplesExpanded: false,
    samplesLoading: false,
    samplesError: '',
    sampleRows: [] as SupplierSample[],
    samplePage: 1,
    samplePageSize: 20,
    sampleHasMore: false,
  };
}

export function hiddenDetailState() {
  return {
    visible: false,
    allowed: false,
    loading: true,
    detail: null,
    form: emptyEditorForm(),
    errors: emptyEditorErrors(),
    auditVisible: false,
    enabledDialog: false,
    samplesExpanded: false,
    sampleRows: [],
    error: '',
    formError: '',
    auditError: '',
    enabledError: '',
    qualificationError: '',
  };
}

export function accessDeniedState(message: string) {
  return {
    allowed: false,
    loading: false,
    detail: null,
    form: emptyEditorForm(),
    sampleRows: [],
    samplesExpanded: false,
    auditVisible: false,
    enabledDialog: false,
    error: message,
  };
}

export function pageTitle(mode: string): string {
  return mode === 'new' ? '新增供应商' : mode === 'edit' ? '编辑供应商' : '供应商档案';
}

export function createRequestId(prefix: string): string {
  return `supplier-${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

export function stableRequestId(
  attempts: Record<string, Attempt | undefined>,
  slot: string,
  fingerprint: string,
): string {
  const prior = attempts[slot];
  if (prior?.fingerprint === fingerprint) return prior.requestId;
  const next = { fingerprint, requestId: createRequestId(slot) };
  attempts[slot] = next;
  return next.requestId;
}

export function actionError(error: unknown): string {
  const message = toPageErrorMessage(error);
  return error && typeof error === 'object' && (error as { code?: unknown }).code === 'UI_API_PENDING'
    ? `UI_API_PENDING：${message}`
    : message;
}

export function createDetailView(detail: SupplierDetail): DetailView {
  return {
    ...detail,
    reviews: detail.reviews.map(item => ({ ...item, conclusionLabel: conclusionLabels[item.conclusion] })),
    riskLabel: riskLabels[detail.riskStatus],
    riskClass: detail.riskStatus === 'normal' ? '' : detail.riskStatus === 'risky' ? 'erp-tag--warning' : 'erp-tag--error',
    reviewLabel: reviewLabels[detail.reviewStatus],
    reviewClass: detail.reviewStatus === 'approved' ? 'erp-tag--success' : detail.reviewStatus === 'pending' ? 'erp-tag--warning' : 'erp-tag--error',
    enabledLabel: detail.enabled ? '启用中' : '已停用',
    enabledClass: detail.enabled ? 'erp-tag--success' : '',
    canViewSamples: detail.sampleCount !== null,
  };
}

export function detailState(detail: SupplierDetail, resetEditor: boolean): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    detail: createDetailView(detail),
    loading: false,
    error: '',
    qualificationError: '',
  };
  if (resetEditor) {
    patch.form = {
      name: detail.name,
      creditCode: detail.creditCode || '',
      factoryAddress: detail.factoryAddress || '',
      contactName: detail.contactName || '',
      contactPhone: detail.contactPhone || '',
      capacity: detail.capacity || '',
      endorsement: detail.endorsement || '',
    };
    patch.errors = emptyEditorErrors();
  }
  return patch;
}

export function supplierInputFromForm(form: EditorForm, qualifications: string[]): SupplierInput {
  return {
    name: form.name.trim(),
    creditCode: form.creditCode.trim().toUpperCase() || null,
    factoryAddress: form.factoryAddress.trim() || null,
    contactName: form.contactName.trim() || null,
    contactPhone: form.contactPhone.trim() || null,
    capacity: form.capacity.trim() || null,
    endorsement: form.endorsement.trim() || null,
    qualifications,
  };
}

export function validateSupplierInput(input: SupplierInput): EditorErrors {
  const errors = emptyEditorErrors();
  if (!input.name) errors.name = '请输入供应商名称';
  else if (input.name.length > 80) errors.name = '供应商名称最多 80 个字';
  if (!input.creditCode) errors.creditCode = '请输入统一社会信用代码';
  else if (!/^[0-9A-Z]{18}$/.test(input.creditCode)) errors.creditCode = '请输入 18 位大写信用代码';
  if (!input.contactName) errors.contactName = '请输入联系人';
  if (!input.contactPhone) errors.contactPhone = '请输入联系电话';
  else if (!/^1[3-9][0-9]{9}$/.test(input.contactPhone)) errors.contactPhone = '请输入 11 位手机号';
  return errors;
}

export function reviewConfirmed(detail: SupplierDetail, conclusion: AuditConclusion): boolean {
  return conclusion === 'risky' ? detail.riskStatus === 'risky' : detail.reviewStatus === conclusion;
}
