const { beginPageRead, cancelPageRead, withAuthGuard, withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { permissionCode } = require('../../miniprogram_npm/@senche/constants/permissions');
const { listMeetingOwners } = require('../../services/meeting-api');
const warehouse = require('../../services/warehouse-api');
const { accessLost, guardPage, listReadError } = require('../../services/page-utils');
const { createMeeting, listMeetings } = require('../../services/meeting-api');
const { toPageErrorMessage } = require('../../services/ui-request');
import type { MeetingDraft, MeetingStatus, MeetingSummary } from '../../services/meeting-api';

type FilterValue = '' | MeetingStatus;
type MeetingRow = MeetingSummary & {
  statusLabel: string;
  statusClass: string;
  scheduledLabel: string;
  progressLabel: string;
  actionLabel: string;
};
type Editor = MeetingDraft & { ownerName: string };
type InputEvent = { detail: { value: string }; currentTarget: { dataset: { field?: keyof Editor } } };
type ValueEvent = { detail: { value: string } };
type TapEvent = { currentTarget: { dataset: { value?: FilterValue; id?: string; status?: MeetingStatus; delta?: string } } };

const PAGE_SIZE = 20;
const emptyEditor = (): Editor => ({ name: '', scheduledAt: '', ownerId: '', ownerName: '', note: '' });
const statusText: Record<MeetingStatus, string> = { preparing: '筹备中', in_progress: '进行中', finished: '已结束' };

function formatTime(value: string): string {
  if (!value) return '—';
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(value);
  return match ? `${match[1]} ${match[2]}` : value;
}

function toRow(meeting: MeetingSummary): MeetingRow {
  return {
    ...meeting,
    statusLabel: statusText[meeting.status],
    statusClass: meeting.status === 'preparing' ? 'erp-tag--warning' : meeting.status === 'in_progress' ? 'erp-tag--primary' : '',
    scheduledLabel: formatTime(meeting.scheduledAt),
    progressLabel: meeting.status === 'preparing'
      ? `已选样品 ${meeting.totalCount} 款`
      : `已评审 ${meeting.reviewedCount}/${meeting.totalCount} 款`,
    actionLabel: meeting.status === 'preparing' ? '准备会议' : meeting.status === 'in_progress' ? '继续评审' : '查看记录',
  };
}

function pendingMessage(error: unknown): string {
  const message = toPageErrorMessage(error, '操作未完成，请稍后重试');
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : '';
  return code === 'UI_API_PENDING' && !message.includes('UI_API_PENDING') ? `${message}（UI_API_PENDING）` : message;
}

Page(guardPage({
  data: {
    allowed: false,
    loading: true,
    busy: false,
    error: '',
    listStatus: 'loading',
    keyword: '',
    status: '' as FilterValue,
    filters: [
      { label: '全部', value: '' },
      { label: '筹备中', value: 'preparing' },
      { label: '进行中', value: 'in_progress' },
      { label: '已结束', value: 'finished' },
    ],
    rows: [] as MeetingRow[],
    page: 1,
    hasMore: false,
    hasFilters: false,
    editorVisible: false,
    editor: emptyEditor(),
    editorDate: '',
    editorTime: '',
    editorDirty: false,
    editorErrors: {} as Record<string, string>,
    editorError: '',
  },
  onShow() {
    this.gone = false;
    return this.refresh();
  },
  onHide() {
    cancelPageRead(this);
    this.setData({
      allowed: false,
      listStatus: 'loading',
      rows: [],
      editorVisible: false,
      editor: emptyEditor(),
      editorDirty: false,
      editorError: '',
    });
    wx.disableAlertBeforeUnload?.();
  },
  onUnload() {
    this.gone = true;
    cancelPageRead(this);
    wx.disableAlertBeforeUnload?.();
  },
  async refresh() {
    const current = beginPageRead(this);
    this.setData({ loading: true, listStatus: 'loading', error: '', rows: [] });
    try {
      await warehouse.startSession();
      const state = { user: warehouse.currentUser(), permissions: warehouse.permissions() };
      if (this.gone || !current()) return;
      const actorId = state.user.id;
      if (this.actorId && this.actorId !== actorId) this.setData({ rows: [], editorVisible: false, editor: emptyEditor() });
      this.actorId = actorId;
      const allowed = warehouse.roleIds().some(id => id === 'super_admin' || id === 'warehouse_manager') && withAuthGuard(warehouse, state)(permissionCode.samplePresentationView, false);
      if (!allowed) {
        this.setData({ allowed: false, loading: false, listStatus: 'error', error: '当前账号没有产品会查看权限' });
        return;
      }
      const result = await listMeetings({
        search: this.data.keyword.trim() || undefined,
        status: this.data.status || undefined,
        page: this.data.page,
        pageSize: PAGE_SIZE,
      });
      if (this.gone || !current()) return;
      if (this.actorId && this.actorId !== warehouse.currentUser()?.id) throw new Error('会话已变化，请重新加载');
      this.setData({
        allowed: true,
        loading: false,
        listStatus: result.availability,
        rows: result.rows.map(toRow),
        hasMore: result.hasMore,
        hasFilters: Boolean(this.data.keyword.trim() || this.data.status),
      });
    } catch (error) {
      if (this.gone || !current()) return;
      const denied = accessLost(error);
      this.setData({
        allowed: denied ? false : this.data.allowed,
        rows: [],
        loading: false,
        listStatus: 'error',
        error: denied ? listReadError(error, '产品会') : toPageErrorMessage(error, '产品会暂时无法加载，请重试'),
      });
    }
  },
  inputKeyword(event: ValueEvent) {
    this.setData({ keyword: event.detail.value });
  },
  searchMeetings() {
    this.setData({ page: 1 });
    return this.refresh();
  },
  selectStatus(event: TapEvent) {
    const status = event.currentTarget.dataset.value || '';
    if (status === this.data.status) return;
    this.setData({ status, page: 1 });
    return this.refresh();
  },
  clearFilters() {
    this.setData({ keyword: '', status: '', page: 1 });
    return this.refresh();
  },
  changePage(event: TapEvent) {
    if (this.data.busy) return;
    const next = this.data.page + Number(event.currentTarget.dataset.delta);
    if (next < 1 || (next > this.data.page && !this.data.hasMore)) return;
    this.setData({ page: next });
    return this.refresh();
  },
  openMeeting(event: TapEvent) {
    const { id, status } = event.currentTarget.dataset;
    if (!id || !status) return;
    const mode = status === 'preparing' ? 'prep' : status === 'in_progress' ? 'review' : 'history';
    wx.navigateTo({ url: `/pages/meeting-session/index?id=${encodeURIComponent(id)}&mode=${mode}` });
  },
  async openEditor() {
    if (!this.data.allowed || this.data.busy) return;
    this.editorRequest = null;
    this.setData({
      editorVisible: true, owners: [],
      editor: { ...emptyEditor(), ownerId: this.actorId, ownerName: warehouse.currentUser().name },
      editorDate: '',
      editorTime: '',
      editorDirty: false,
      editorErrors: {},
      editorError: '',
    });
    try {
      const owners = await listMeetingOwners();
      if (this.data.editorVisible && this.actorId === warehouse.currentUser()?.id) this.setData({ owners });
    } catch (error) {
      if (this.data.editorVisible) this.setData({ editorError: toPageErrorMessage(error, '负责人加载失败，请重新打开') });
    }
  },
  markEditorDirty() {
    this.setData({ editorDirty: true });
    wx.enableAlertBeforeUnload?.({ message: '产品会资料尚未保存，确定离开吗？' });
  },
  inputEditor(event: InputEvent) {
    const field = event.currentTarget.dataset.field;
    if (field !== 'name' && field !== 'note') return;
    this.setData({ [`editor.${field}`]: event.detail.value, [`editorErrors.${field}`]: '', editorError: '' });
    this.markEditorDirty();
  },
  pickEditorDate(event: ValueEvent) {
    this.setData({ editorDate: event.detail.value, 'editorErrors.scheduledAt': '', editorError: '' });
    this.markEditorDirty();
  },
  pickEditorTime(event: ValueEvent) {
    this.setData({ editorTime: event.detail.value, 'editorErrors.scheduledAt': '', editorError: '' });
    this.markEditorDirty();
  },
  chooseOwner(event: ValueEvent) {
    const owner = this.data.owners[Number(event.detail.value)];
    if (!owner) return;
    this.setData({ 'editor.ownerId': owner.id, 'editor.ownerName': owner.name, 'editorErrors.ownerId': '', editorDirty: true });
    this.markEditorDirty();
  },
  async closeEditor() {
    if (this.data.busy || !this.data.editorVisible) return;
    if (this.data.editorDirty) {
      const result = await wx.showModal({ title: '放弃未保存内容？', content: '会议名称、时间、负责人和备注尚未保存。', confirmText: '放弃' });
      if (!result.confirm) return;
    }
    this.editorRequest = null;
    this.setData({ editorVisible: false, editorDirty: false, editorError: '' });
    wx.disableAlertBeforeUnload?.();
  },
  stopTap() {},
  async saveEditor() {
    if (!this.data.editorVisible || this.data.busy) return;
    const editor: Editor = this.data.editor;
    const name = editor.name.trim();
    const scheduledAt = this.data.editorDate && this.data.editorTime
      ? `${this.data.editorDate} ${this.data.editorTime}`
      : '';
    const errors: Record<string, string> = {};
    if (!name) errors.name = '请输入会议名称';
    else if (name.length > 50) errors.name = '会议名称最多 50 字';
    if (!scheduledAt) errors.scheduledAt = '请选择完整的会议日期和时间';
    if (!editor.ownerId) errors.ownerId = '请选择负责人';
    this.setData({ editorErrors: errors, editorError: '' });
    if (Object.keys(errors).length) return;
    const draft: MeetingDraft = { name, scheduledAt, ownerId: editor.ownerId, note: editor.note.trim() };
    const signature = JSON.stringify(draft);
    if (!this.editorRequest || this.editorRequest.signature !== signature) {
      this.editorRequest = {
        signature,
        requestId: `meeting-create-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      };
    }
    return withSubmitLock(this, async () => {
      try {
        const created = await createMeeting(draft, this.editorRequest.requestId);
        if (this.gone) return;
        this.setData({ editorVisible: false, editorDirty: false });
        wx.disableAlertBeforeUnload?.();
        wx.navigateTo({ url: `/pages/meeting-session/index?id=${encodeURIComponent(created.id)}&mode=prep` });
      } catch (error) {
        if (!this.gone) this.setData({ editorError: pendingMessage(error) });
      }
    }, { editorError: '' }, () => !this.gone);
  },
}));
