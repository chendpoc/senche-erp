import type { TodoOverview, WorkflowBucket } from '../../services/todo-api';

export type PickerEvent = { detail: { value: string | number } };
export type CategoryTap = { currentTarget: { dataset: { index: number } } };

export interface CategoryOption {
  id: string;
  parentId: string;
  name: string;
  label: string;
  path: string[];
}

interface CategoryAncestor {
  label: string;
  index: number;
}

interface ProfileRoleSource {
  canWorkbench?: boolean;
  role?: string;
}

interface LibraryCellSample {
  inventoryLabel?: string;
  statusLabel?: string;
  stageLabel?: string;
  meetingLabel?: string;
  inventoryStatus?: string;
  pendingInboundQuantity?: number | string;
  quantity?: number | null;
  stockQuantity?: number | null;
  receivedQuantity?: number | null;
}

export const todoBuckets: { value: WorkflowBucket | ''; label: string }[] = [
  { value: '', label: '全部流程' },
  { value: 'supplement', label: '待补录' },
  { value: 'submit', label: '待提交' },
  { value: 'approve', label: '待审批' },
  { value: 'rework', label: '被退回' },
];

export const todoBucketLabels: Record<string, string> = {
  supplement: '待补录', submit: '待提交', approve: '待审批', rework: '被退回',
};

export function emptyTodoOverview(): TodoOverview {
  return {
    receive: { rows: [], total: null, availability: 'ready' },
    inbound: { rows: [], total: null, availability: 'ready' },
    workflow: { rows: [], total: null, availability: 'ready' },
    badgeTotal: null,
  };
}

export function pageTitle(tab: string): string {
  return tab === 'profile' ? '我的' : tab === 'todo' ? '待办' : '样品库';
}

export function profileRole(user: ProfileRoleSource): string {
  if (user.canWorkbench) return '管理员';
  if (user.role === 'admin') return '仓库操作员';
  if (user.role === 'internalBuyer') return '内部买手';
  return '外部买手';
}

export function libraryCell<T extends LibraryCellSample>(sample: T) {
  const statusLabel = sample.inventoryLabel || sample.statusLabel || sample.stageLabel || '—';
  const tone: 'success' | 'warning' | 'primary' = sample.inventoryStatus === 'stored' ? 'success'
    : Number(sample.pendingInboundQuantity) > 0 || sample.inventoryStatus === 'not_stocked' ? 'warning' : 'primary';
  const meta = [
    sample.quantity != null ? `申报 ${sample.quantity} 件` : '',
    Number(sample.pendingInboundQuantity) > 0 ? `待确认入库 ${sample.pendingInboundQuantity} 件` : '',
    sample.stockQuantity != null ? `当前在库 ${sample.stockQuantity} 件` : '',
    sample.receivedQuantity != null && !sample.stockQuantity ? `累计实收 ${sample.receivedQuantity} 件` : '',
    sample.stageLabel || sample.meetingLabel || '',
  ].filter(Boolean).join('　');
  return { ...sample, cellStatusLabel: statusLabel, cellTone: tone, cellMeta: meta };
}

export function categoryDraft(options: CategoryOption[], selected: number) {
  const index = options[selected] ? selected : 0;
  const ancestors: CategoryAncestor[] = [];
  let cursor = index;
  while (cursor > 0) {
    ancestors.unshift({ label: options[cursor].name, index: cursor });
    cursor = options.findIndex(node => node.id === options[cursor].parentId);
  }
  const columns = [0, ...ancestors.map(node => node.index)].map((parent, depth) => ({
    parent,
    active: ancestors[depth]?.index ?? (depth === 0 ? 0 : -1),
    choices: options.flatMap((node, child) =>
      child && node.parentId === options[parent].id ? [{ label: node.name, index: child }] : []),
  })).filter(column => column.choices.length);
  return { draftCategoryIndex: index, categoryTrail: ancestors, categoryColumns: columns.slice(-3) };
}
