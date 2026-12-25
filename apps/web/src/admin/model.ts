import type { WorkflowAction, StageOverview } from '@senche/utils/workflow-stage';
export type { WorkflowAction } from '@senche/utils/workflow-stage';
import type { BatchFormTemplate, IntakeProgress, preparationLabels } from '@senche/constants';

export interface Sample {
  independent?: boolean;
  intake?: IntakeProgress;
  receiptForm?: BatchFormTemplate | null;
  inspectionForm?: BatchFormTemplate | null;
  selectionStage?: string;
  meetingOutcome?: 'selected' | 'returned' | 'keep_sample' | 'eliminated' | null;
  selectionVersion?: number;
  selectionLabel?: string;
  preparationStatus?: keyof typeof preparationLabels;
  id: string;
  name: string;
  code: string;
  productCode?: string;
  qrCode?: string;
  status: string;
  reviewStatus?: 'draft' | 'pending' | 'approved';
  inventoryStatus?: 'not_stocked' | 'stored';
  categoryId?: string;
  supplierId?: string;
  supplier?: string;
  deliveryMode: 'courier' | 'onsite';
  archivedAt?: string;
  version: number;
  shelfId?: string;
  tags: string[];
  verified: boolean;
  verifiedBy?: string;
  verifiedAt?: string;
  ownerId?: string;
  ownerName?: string;
  submitterId?: string;
  submitterName?: string;
  categoryName?: string;
  expectedQuantity?: number;
  receivedQuantity?: number;
  actualReceivedQuantity?: number;
  remainingQuantity?: number;
  pendingInboundQuantity?: number;
  quarantinedQuantity?: number;
  stockedQuantity?: number;
  currentStockQuantity?: number;
  stockByShelf?: { shelfId: string; quantity: number }[];
  shortClose?: { gap: number; reason: string; closedAt: string };
  createdAt?: string;
  updatedAt?: string;
  carrier?: string;
  trackingNumber?: string;
  material: {
    quantity?: number;
    referencePrice?: number;
    productImages?: string[];
    photoKinds?: string[];
    documents?: { name: string; fileId: string; kind?: '检测报告' }[];
    parameters?: string;
    factoryEndorsement?: string;
    qualifications?: string[];
    capacity?: string;
    notes?: string;
  };
}
export interface Option {
  id: string;
  name: string;
  code?: string;
  parentId?: string;
  codePrefix?: string;
  isFood?: boolean;
  enabled?: boolean;
  version?: number;
  [key: string]: unknown;
}
export interface Page<T> {
  rows: T[];
  page?: number;
  pageSize?: number;
  hasMore?: boolean;
  blind?: boolean;
}
export interface SampleFlowNode {
  key: string;
  title: string;
  kind: string;
  state: 'completed' | 'current' | 'pending';
  layout?: { x: number; y: number };
  formName?: string;
  assigneePolicy?: {
    kind: 'owner' | 'role' | 'department_head' | 'user' | 'category_role';
    id?: string;
  };
  allowedActions?: WorkflowAction[];
}
export interface SampleFlow {
  instanceId?: string;
  status: string;
  version?: number;
  currentNodeKey?: string;
  activeNodes: string[];
  completedNodes: string[];
  nodes: SampleFlowNode[];
  transitions: { from: string; to: string; rework?: boolean }[];
}
export interface SampleTimelineEvent {
  id: string;
  at: string;
  action: string;
  nodeKey?: string;
  nodeTitle?: string;
  orderDecision?: 'order' | 'decline';
  actorId?: string;
  actorName: string;
  detail: unknown;
  comment?: string;
}
interface BatchSubmission {
  formVersionId?: string | null;
  formValues?: Record<string, unknown>;
  evidenceFiles?: string[];
}
export interface Inspection extends BatchSubmission {
  revision: number;
  outcome: 'passed' | 'failed' | 'closed';
  reason: string;
  recordedAt: string;
  actorId: string;
}
export interface SampleBatch extends BatchSubmission {
  inspections?: Inspection[];
  id: string;
  sampleId: string;
  quantity: number;
  state: 'pending' | 'late' | 'quarantined' | 'confirmed' | 'voided';
  version: number;
  receivedAt: string;
  confirmedAt?: string;
  assignedShelfId?: string;
  shelfId?: string;
  trackingNumber?: string;
  note?: string;
  receivedByName?: string;
  confirmedByName?: string;
}
export interface SampleWorkspace {
  sample: Sample;
  missingFields?: string[];
  flow: SampleFlow;
  timeline: SampleTimelineEvent[];
  batches: SampleBatch[];
  attachments: { id: string; fileId: string; kind?: string; createdAt: string }[];
  blind: boolean;
}
export interface WorkflowField {
  affectsFields?: boolean;
  field_key: string;
  label: string;
  type:
    | 'short_text'
    | 'long_text'
    | 'number'
    | 'decimal'
    | 'date'
    | 'select'
    | 'multi_select'
    | 'image'
    | 'file'
    | 'reference';
  permission: 'readonly' | 'fill_once' | 'supplement_only' | 'editable';
  value: unknown;
  required?: boolean;
  options?: string[];
  validation?: {
    required?: boolean;
    placeholder?: string;
    min?: number;
    max?: number;
    options?: string[];
  };
  reference?: 'biz_category' | 'biz_shelf' | 'biz_supplier' | 'sys_user';
}
export interface WorkflowView {
  manageRecords?: boolean;
  records?: Record<string, WorkflowField[]>;
  highlights?: { risk?: string; credentials?: string; quote?: number; bom?: boolean };
  overview?: StageOverview;
  submitBlocked?: string;
  shared?: boolean;
  definitionId?: string;
  canSkip?: boolean;
  returnOptions?: { label: string; value: string }[];
  formVersionId?: string;
  taskId?: string;
  formRevision?: number;
  required?: boolean;
  boundForms?: Pick<
    WorkflowView,
    | 'nodeKey'
    | 'title'
    | 'fields'
    | 'allowedActions'
    | 'formVersionId'
    | 'taskId'
    | 'formRevision'
    | 'required'
    | 'history'
  >[];
  history?: {
    revision: number;
    actorId: string;
    actorName: string;
    at: string;
    values: Record<string, unknown>;
    changes: unknown[];
  }[];
  sampleId: string;
  instanceId: string;
  activeTaskId?: string;
  expectedVersion: number;
  currentNodeKey: string;
  nodeKey: string;
  title: string;
  status: string;
  activeNodes: { nodeKey: string; title: string; status: string; selectable?: boolean }[];
  fields: WorkflowField[];
  allowedActions: WorkflowAction[];
}
export interface Receipt {
  inspections?: Inspection[];
  id: string;
  receiptBatchId?: string;
  sampleId?: string;
  state: 'pending' | 'late' | 'quarantined' | 'confirmed' | 'voided';
  version: number;
  quantity: number;
  tracking_number?: string;
}
export const statusLabel: Record<string, string> = {
  not_stocked: '未入库',
  pending: '待收样',
  transit: '运输中',
  stored: '已入库',
  sealed: '已封存',
  onsite: '现场提报',
};
export const statusColor: Record<string, string> = {
  not_stocked: 'gold',
  pending: 'gold',
  transit: 'geekblue',
  stored: 'green',
  sealed: 'default',
  onsite: 'orange',
};
