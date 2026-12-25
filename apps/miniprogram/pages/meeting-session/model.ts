const { toPageErrorMessage } = require('../../services/ui-request');
import type {
  MeetingCandidate,
  MeetingDecision,
  MeetingDraft,
  MeetingRosterItem,
  MeetingSession,
  MeetingStatus,
  MeetingSummary,
} from '../../services/meeting-api';

export type Mode = 'prep' | 'review' | 'history';
export type Editor = MeetingDraft & { ownerName: string };
export type ReviewDraft = { decision: MeetingDecision | null; note: string; dirty: boolean };
export type CandidateRow = MeetingCandidate & { selectable: boolean; selected: boolean; eligibilityLabel: string };
export type RosterRow = MeetingRosterItem & { canMoveUp: boolean; canMoveDown: boolean };
export type HistoryRow = MeetingRosterItem & { decisionLabel: string; decisionClass: string; reviewedLabel: string };
export type TapEvent = { currentTarget: { dataset: {
  id?: string; sampleId?: string; delta?: string; decision?: MeetingDecision; dialog?: string; field?: string;
} } };
export type ValueEvent = { detail: { value: string } };
export type PendingWrite = (requestId: string) => Promise<unknown>;

export const PAGE_SIZE = 20;
const decisionText: Record<MeetingDecision, string> = { selected: '定品', keep_sample: '留样', eliminated: '淘汰' };
const statusText: Record<MeetingStatus, string> = { preparing: '筹备中', in_progress: '进行中', finished: '已结束' };

export function emptyEditor(): Editor {
  return { name: '', scheduledAt: '', ownerId: '', ownerName: '', note: '' };
}

export function initialPageData() {
  return {
    mode: 'prep' as Mode, meetingId: '', navTitle: '会议详情', allowed: false, loading: true, busy: false,
    readStatus: 'loading', error: '', mutationError: '', session: null as MeetingSession | null,
    meeting: null as MeetingSummary | null, statusLabel: '', statusClass: '', scheduledLabel: '—',
    roster: [] as RosterRow[], reviews: [] as HistoryRow[], canStart: false, canFinish: false,
    editorVisible: false, editor: emptyEditor(), editorDate: '', editorTime: '', editorDirty: false,
    editorErrors: {} as Record<string, string>, editorError: '', cancelVisible: false, startVisible: false,
    endVisible: false, addVisible: false, candidateStatus: 'loading', candidateError: '', candidateKeyword: '',
    candidateRows: [] as CandidateRow[], candidateHasMore: false, selectedCandidateIds: [] as string[],
    currentIndex: 0, currentReview: null as MeetingRosterItem | null,
    reviewDecision: null as MeetingDecision | null, reviewNote: '', reviewDirty: false, reviewError: '',
  };
}

export function clearedPageData() {
  return {
    allowed: false, session: null, meeting: null, roster: [], reviews: [], currentReview: null,
    candidateRows: [], selectedCandidateIds: [], editorVisible: false, editorDirty: false,
    addVisible: false, cancelVisible: false, startVisible: false, endVisible: false, reviewDirty: false,
  };
}

export function meetingMode(value?: string): Mode {
  return value === 'review' || value === 'history' ? value : 'prep';
}

export function meetingNavTitle(mode: Mode): string {
  return mode === 'review' ? '逐款评审' : mode === 'history' ? '会议记录' : '会议详情';
}

export function canStartMeeting(meeting: Pick<MeetingSummary, 'status' | 'totalCount'> | null): boolean {
  return meeting?.status === 'preparing' && meeting.totalCount > 0;
}

export function canFinishMeeting(meeting: Pick<MeetingSummary, 'status' | 'totalCount' | 'reviewedCount'> | null): boolean {
  return meeting?.status === 'in_progress' && meeting.totalCount > 0 && meeting.reviewedCount === meeting.totalCount;
}

export function formatTime(value: string | null): string {
  if (!value) return '—';
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(value);
  return match ? `${match[1]} ${match[2]}` : value;
}

export function splitTime(value: string): { date: string; time: string } {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(value);
  return match ? { date: match[1], time: match[2] } : { date: '', time: '' };
}

export function pendingMessage(error: unknown): string {
  const message = toPageErrorMessage(error, '操作未完成，请稍后重试');
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : '';
  return code === 'UI_API_PENDING' && !message.includes('UI_API_PENDING') ? `${message}（UI_API_PENDING）` : message;
}

export function historyView(meeting: MeetingSummary, reviews: MeetingRosterItem[]) {
  return {
    meeting,
    statusLabel: statusText[meeting.status],
    scheduledLabel: formatTime(meeting.scheduledAt),
    reviews: reviews.map(toHistoryRow),
  };
}

function toHistoryRow(review: MeetingRosterItem): HistoryRow {
  const decision = review.decision;
  return {
    ...review,
    decisionLabel: decision ? decisionText[decision] : '未评审',
    decisionClass: decision === 'selected' ? 'erp-tag--success' : decision === 'keep_sample' ? 'erp-tag--warning' : decision === 'eliminated' ? 'erp-tag--error' : '',
    reviewedLabel: [review.reviewerName ? `评审人 ${review.reviewerName}` : '', formatTime(review.reviewedAt)].filter(value => value && value !== '—').join(' · '),
  };
}

function sortedRoster(session: MeetingSession): MeetingRosterItem[] {
  return [...session.roster].sort((a, b) => a.sortOrder - b.sortOrder);
}

export function sessionView(session: MeetingSession) {
  const roster = sortedRoster(session);
  const current = { ...session, roster };
  return {
    session: current,
    meeting: current,
    statusLabel: statusText[session.status],
    statusClass: session.status === 'preparing' ? 'erp-tag--warning' : 'erp-tag--primary',
    scheduledLabel: formatTime(session.scheduledAt),
    roster: roster.map((item, index) => ({ ...item, canMoveUp: index > 0, canMoveDown: index + 1 < roster.length })),
    canStart: canStartMeeting(session),
    canFinish: canFinishMeeting(session),
  };
}

export function editorForSession(session: MeetingSession) {
  return {
    editor: { name: session.name, scheduledAt: session.scheduledAt, ownerId: session.ownerId, ownerName: session.ownerName, note: session.note },
    ...splitTime(session.scheduledAt),
  };
}

export function validateEditor(editor: Editor, date: string, time: string) {
  const name = editor.name.trim();
  const scheduledAt = date && time ? `${date} ${time}` : '';
  const errors: Record<string, string> = {};
  if (!name) errors.name = '请输入会议名称';
  else if (name.length > 50) errors.name = '会议名称最多 50 字';
  if (!scheduledAt) errors.scheduledAt = '请选择完整的会议日期和时间';
  if (!editor.ownerId) errors.ownerId = '请选择负责人';
  const draft: MeetingDraft = { name, scheduledAt, ownerId: editor.ownerId, note: editor.note.trim() };
  return { errors, draft };
}

export function candidateView(candidate: MeetingCandidate, selectedIds: string[]): CandidateRow {
  return {
    ...candidate,
    selectable: !candidate.added && candidate.eligibility === 'eligible',
    selected: selectedIds.includes(candidate.sampleId),
    eligibilityLabel: candidate.added ? '已添加' : candidate.eligibility === 'eligible' ? '' : candidate.eligibility || '不可添加',
  };
}

export function reorderedSampleIds(rows: RosterRow[], sampleId: string, delta: number): string[] | null {
  const ordered = [...rows].sort((a, b) => a.sortOrder - b.sortOrder);
  const index = ordered.findIndex(item => item.sampleId === sampleId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= ordered.length) return null;
  const [item] = ordered.splice(index, 1);
  ordered.splice(target, 0, item);
  return ordered.map(row => row.sampleId);
}

export function hasUnsaved(editorDirty: boolean, selectedIds: string[], drafts: Record<string, ReviewDraft>): boolean {
  return Boolean(editorDirty || selectedIds.length || Object.values(drafts).some(draft => draft.dirty));
}

export function reviewAt(session: MeetingSession, index: number, drafts: Record<string, ReviewDraft>) {
  const roster = sortedRoster(session);
  const currentIndex = Math.max(0, Math.min(index, roster.length - 1));
  const currentReview = roster[currentIndex] || null;
  if (!currentReview) return null;
  const draft = drafts[currentReview.sampleId] || { decision: currentReview.decision, note: currentReview.note, dirty: false };
  return {
    currentIndex,
    currentReview,
    draft,
    patch: {
      currentIndex,
      currentReview,
      reviewDecision: draft.decision,
      reviewNote: draft.note,
      reviewDirty: draft.dirty,
      reviewError: '',
    },
  };
}

export function mergeReviewDraft(item: MeetingRosterItem, current: ReviewDraft | undefined, patch: Partial<ReviewDraft>): ReviewDraft {
  const base = current || { decision: item.decision, note: item.note, dirty: false };
  const next = { ...base, ...patch };
  next.dirty = next.decision !== item.decision || next.note !== item.note;
  return next;
}
