const { beginPageRead, cancelPageRead, withAuthGuard, withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { permissionCode } = require('../../miniprogram_npm/@senche/constants/permissions');
const { listMeetingOwners } = require('../../services/meeting-api');
const warehouse = require('../../services/warehouse-api');
const { accessLost, guardPage, listReadError } = require('../../services/page-utils');
const {
  addMeetingSamples, cancelMeeting, clearMeetingRoster, finishMeeting, getMeetingHistory, getMeetingSession,
  removeMeetingSample, reorderMeetingRoster, saveMeetingReview, searchMeetingCandidates, startMeeting, updateMeeting,
} = require('../../services/meeting-api');
const { toPageErrorMessage } = require('../../services/ui-request');
const {
  PAGE_SIZE, canFinishMeeting, canStartMeeting, candidateView, clearedPageData, editorForSession, hasUnsaved,
  historyView, initialPageData, meetingMode, meetingNavTitle, mergeReviewDraft, pendingMessage, reorderedSampleIds,
  reviewAt, sessionView, validateEditor,
} = require('./model');
import type { MeetingDecision, MeetingSession } from '../../services/meeting-api';
import type { CandidateRow, PendingWrite, ReviewDraft, RosterRow, TapEvent, ValueEvent } from './model';

export { canStartMeeting, canFinishMeeting } from './model';

Page(guardPage({
  data: initialPageData(),
  onLoad(options: { id?: string; mode?: string }) {
    try { this.meetingId = options.id ? decodeURIComponent(options.id) : ''; } catch { this.meetingId = ''; }
    const mode = meetingMode(options.mode);
    this.setData({
      mode, meetingId: this.meetingId, navTitle: meetingNavTitle(mode),
      readStatus: this.meetingId ? 'loading' : 'error', error: this.meetingId ? '' : '会议链接无效',
    });
    this.operationRequests = {};
    this.reviewDrafts = {};
  },
  onShow() {
    this.gone = false;
    if (this.meetingId) return this.refresh();
    this.setData({ loading: false });
  },
  onHide() {
    cancelPageRead(this);
    this.candidateSequence = (this.candidateSequence || 0) + 1;
    this.reviewDrafts = {};
    this.operationRequests = {};
    this.setData(clearedPageData());
    wx.disableAlertBeforeUnload?.();
  },
  onUnload() {
    this.gone = true;
    cancelPageRead(this);
    wx.disableAlertBeforeUnload?.();
  },
  async refresh() {
    const current = beginPageRead(this);
    this.setData({ loading: true, readStatus: 'loading', error: '', mutationError: '', session: null, meeting: null, roster: [], reviews: [] });
    try {
      await warehouse.startSession();
      const state = { user: warehouse.currentUser(), permissions: warehouse.permissions() };
      if (this.gone || !current()) return;
      const actorId = state.user.id;
      if (this.actorId && this.actorId !== actorId) {
        this.reviewDrafts = {};
        this.operationRequests = {};
        this.setData({ session: null, meeting: null, roster: [], reviews: [], currentReview: null });
      }
      this.actorId = actorId;
      const allowed = warehouse.roleIds().some(id => id === 'super_admin' || id === 'warehouse_manager') && withAuthGuard(warehouse, state)(permissionCode.samplePresentationView, false);
      if (!allowed) {
        this.setData({ allowed: false, loading: false, readStatus: 'error', error: '当前账号没有产品会查看权限' });
        return;
      }
      if (this.data.mode === 'history') {
        const result = await getMeetingHistory(this.meetingId);
        if (this.gone || !current()) return;
        if (this.actorId && this.actorId !== warehouse.currentUser()?.id) throw new Error('会话已变化，请重新加载');
        if (!result.meeting) throw new Error('会议不存在或不可查看');
        if (result.meeting.status !== 'finished') throw new Error('会议尚未结束，请返回场次列表重新进入');
        this.setData({ allowed: true, loading: false, readStatus: 'ready', ...historyView(result.meeting, result.reviews) });
        return;
      }
      const result = await getMeetingSession(this.meetingId);
      if (this.gone || !current()) return;
      if (this.actorId && this.actorId !== warehouse.currentUser()?.id) throw new Error('会话已变化，请重新加载');
      const session = result.session;
      if (!session) throw new Error('会议不存在或不可查看');
      const expected = this.data.mode === 'prep' ? 'preparing' : 'in_progress';
      if (session.status !== expected) throw new Error('会议状态已变化，请返回场次列表重新进入');
      this.setData({ allowed: true, loading: false, readStatus: 'ready', ...sessionView(session) });
      if (this.data.mode === 'review') this.renderReview(this.data.currentIndex);
    } catch (error) {
      if (this.gone || !current()) return;
      const denied = accessLost(error);
      this.reviewDrafts = denied ? {} : this.reviewDrafts;
      this.setData({
        allowed: denied ? false : this.data.allowed, loading: false, readStatus: 'error',
        session: null, meeting: null, roster: [], reviews: [], currentReview: null,
        error: denied ? listReadError(error, '产品会') : toPageErrorMessage(error, '会议暂时无法加载，请重试'),
      });
    }
  },
  hasUnsaved(): boolean {
    return hasUnsaved(this.data.editorDirty, this.data.selectedCandidateIds, this.reviewDrafts || {});
  },
  markUnsaved() { wx.enableAlertBeforeUnload?.({ message: '产品会有尚未保存的内容，确定离开吗？' }); },
  async confirmDiscard(): Promise<boolean> {
    if (!this.hasUnsaved()) return true;
    const result = await wx.showModal({ title: '离开前确认', content: '当前有尚未保存的表单、选择或评审内容。', confirmText: '继续离开' });
    return result.confirm;
  },
  async goBack() {
    if (this.data.busy || !(await this.confirmDiscard())) return;
    this.reviewDrafts = {};
    this.setData({ editorDirty: false, selectedCandidateIds: [] });
    wx.disableAlertBeforeUnload?.();
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/meetings/index' }) });
  },
  stopTap() {},
  requestFor(key: string, signature: string): string {
    const previous = this.operationRequests[key];
    if (previous?.signature === signature) return previous.requestId;
    const requestId = `meeting-${key}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    this.operationRequests[key] = { signature, requestId };
    return requestId;
  },
  async submitPending(key: string, signature: string, write: PendingWrite, errorField = 'mutationError') {
    return withSubmitLock(this, async () => {
      try {
        await write(this.requestFor(key, signature));
        if (this.gone) return;
        delete this.operationRequests[key];
        if (key.startsWith('review:')) delete this.reviewDrafts[key.slice(7)];
        if (key === 'cancel') {
          wx.disableAlertBeforeUnload?.();
          wx.navigateBack();
          return;
        }
        const mode = key === 'start' ? 'review' : key === 'finish' ? 'history' : this.data.mode;
        this.setData({ mode, navTitle: meetingNavTitle(mode), editorDirty: false, selectedCandidateIds: [],
          editorVisible: false, addVisible: false, cancelVisible: false, startVisible: false, endVisible: false });
        if (!this.hasUnsaved()) wx.disableAlertBeforeUnload?.();
        await this.refresh();
      } catch (error) {
        if (!this.gone) this.setData({ [errorField]: pendingMessage(error) });
      }
    }, { [errorField]: '' }, () => !this.gone);
  },
  async openEditor() {
    const session: MeetingSession | null = this.data.session;
    if (session?.status !== 'preparing' || this.data.busy) return;
    const value = editorForSession(session);
    this.setData({
      editorVisible: true, owners: [], editor: value.editor, editorDate: value.date, editorTime: value.time,
      editorDirty: false, editorErrors: {}, editorError: '',
    });
    try {
      const owners = await listMeetingOwners();
      if (this.data.editorVisible && this.actorId === warehouse.currentUser()?.id) this.setData({ owners });
    } catch (error) {
      if (this.data.editorVisible) this.setData({ editorError: toPageErrorMessage(error, '负责人加载失败，请重新打开') });
    }
  },
  inputEditor(event: ValueEvent & TapEvent) {
    const field = event.currentTarget.dataset.field;
    if (field !== 'name' && field !== 'note') return;
    this.setData({ [`editor.${field}`]: event.detail.value, [`editorErrors.${field}`]: '', editorError: '', editorDirty: true });
    this.markUnsaved();
  },
  pickEditorDate(event: ValueEvent) {
    this.setData({ editorDate: event.detail.value, 'editorErrors.scheduledAt': '', editorError: '', editorDirty: true });
    this.markUnsaved();
  },
  pickEditorTime(event: ValueEvent) {
    this.setData({ editorTime: event.detail.value, 'editorErrors.scheduledAt': '', editorError: '', editorDirty: true });
    this.markUnsaved();
  },
  chooseOwner(event: ValueEvent) {
    const owner = this.data.owners[Number(event.detail.value)];
    if (!owner) return;
    this.setData({ 'editor.ownerId': owner.id, 'editor.ownerName': owner.name, 'editorErrors.ownerId': '', editorDirty: true });
    this.markUnsaved();
  },
  async closeEditor() {
    if (this.data.busy) return;
    if (this.data.editorDirty) {
      const result = await wx.showModal({ title: '放弃未保存修改？', content: '会议资料尚未保存。', confirmText: '放弃' });
      if (!result.confirm) return;
    }
    this.setData({ editorVisible: false, editorDirty: false, editorError: '' });
    if (!this.hasUnsaved()) wx.disableAlertBeforeUnload?.();
  },
  saveEditor() {
    const session: MeetingSession | null = this.data.session;
    if (session?.status !== 'preparing' || !this.data.editorVisible) return;
    const { errors, draft } = validateEditor(this.data.editor, this.data.editorDate, this.data.editorTime);
    this.setData({ editorErrors: errors, editorError: '' });
    if (Object.keys(errors).length) return;
    return this.submitPending('update', JSON.stringify({ id: session.id, version: session.version, input: draft }),
      requestId => updateMeeting(session.id, draft, session.version, requestId), 'editorError');
  },
  openCancel() {
    if (this.data.session?.status === 'preparing') this.setData({ cancelVisible: true, mutationError: '' });
  },
  closeDialog(event: TapEvent) {
    const dialog = event.currentTarget.dataset.dialog;
    if (!this.data.busy && dialog) this.setData({ [`${dialog}Visible`]: false, mutationError: '' });
  },
  confirmCancel() {
    const session: MeetingSession | null = this.data.session;
    if (session?.status !== 'preparing') return;
    return this.submitPending('cancel', `${session.id}:${session.version}`, requestId => cancelMeeting(session.id, session.version, requestId));
  },
  openAdd() {
    if (this.data.session?.status !== 'preparing' || this.data.busy) return;
    this.setData({
      addVisible: true, candidateStatus: 'loading', candidateError: '', candidateKeyword: '', candidateRows: [],
      candidateHasMore: false, selectedCandidateIds: [], mutationError: '',
    });
    this.candidatePage = 1;
    return this.loadCandidates();
  },
  async loadCandidates(append = false) {
    if (!this.data.addVisible || this.data.session?.status !== 'preparing') return;
    const sequence = (this.candidateSequence || 0) + 1;
    this.candidateSequence = sequence;
    this.setData({ candidateStatus: 'loading', candidateError: '', ...(append ? {} : { candidateRows: [] }) });
    try {
      const result = await searchMeetingCandidates({
        meetingId: this.meetingId, keyword: this.data.candidateKeyword.trim(), page: this.candidatePage || 1, pageSize: PAGE_SIZE,
      });
      if (this.gone || sequence !== this.candidateSequence || !this.data.addVisible) return;
      if (this.actorId && this.actorId !== warehouse.currentUser()?.id) throw new Error('会话已变化，请重新加载');
      const previous: CandidateRow[] = append ? this.data.candidateRows : [];
      const rows = previous.concat(result.rows.map(row => candidateView(row, this.data.selectedCandidateIds)));
      this.setData({ candidateStatus: result.availability, candidateRows: rows, candidateHasMore: result.hasMore });
    } catch (error) {
      if (this.gone || sequence !== this.candidateSequence) return;
      this.setData({ candidateStatus: 'error', candidateRows: [], candidateError: toPageErrorMessage(error, '候选样品暂时无法加载') });
    }
  },
  inputCandidateKeyword(event: ValueEvent) { this.setData({ candidateKeyword: event.detail.value }); },
  retryCandidates() { return this.loadCandidates(); },
  searchCandidates() {
    this.candidatePage = 1;
    this.setData({ selectedCandidateIds: [] });
    return this.loadCandidates();
  },
  moreCandidates() {
    if (!this.data.candidateHasMore || this.data.candidateStatus === 'loading') return;
    this.candidatePage = (this.candidatePage || 1) + 1;
    return this.loadCandidates(true);
  },
  toggleCandidate(event: TapEvent) {
    const candidate = this.data.candidateRows.find((row: CandidateRow) => row.sampleId === event.currentTarget.dataset.sampleId);
    if (!candidate || candidate.added) return;
    if (!candidate.selectable) {
      wx.showToast({ title: candidate.eligibilityLabel || '当前样品不可添加', icon: 'none' });
      return;
    }
    const selected = new Set<string>(this.data.selectedCandidateIds);
    if (selected.has(candidate.sampleId)) selected.delete(candidate.sampleId); else selected.add(candidate.sampleId);
    const selectedCandidateIds = [...selected];
    this.setData({
      selectedCandidateIds,
      candidateRows: this.data.candidateRows.map((row: CandidateRow) => ({ ...row, selected: selected.has(row.sampleId) })),
      mutationError: '',
    });
    if (selectedCandidateIds.length) this.markUnsaved(); else if (!this.hasUnsaved()) wx.disableAlertBeforeUnload?.();
  },
  async closeAdd() {
    if (this.data.busy) return;
    if (this.data.selectedCandidateIds.length) {
      const result = await wx.showModal({ title: '放弃已选样品？', content: '已选样品尚未加入本场名单。', confirmText: '放弃' });
      if (!result.confirm) return;
    }
    this.candidateSequence = (this.candidateSequence || 0) + 1;
    this.setData({ addVisible: false, selectedCandidateIds: [], candidateRows: [], mutationError: '' });
    if (!this.hasUnsaved()) wx.disableAlertBeforeUnload?.();
  },
  addSelected() {
    const session: MeetingSession | null = this.data.session;
    const sampleIds: string[] = this.data.selectedCandidateIds;
    if (session?.status !== 'preparing') return;
    if (!sampleIds.length) {
      this.setData({ mutationError: '请先选择可添加的样品' });
      return;
    }
    return this.submitPending('add', JSON.stringify({ id: session.id, version: session.version, sampleIds }),
      requestId => addMeetingSamples(session.id, sampleIds, session.version, requestId));
  },
  async removeRosterItem(event: TapEvent) {
    const session: MeetingSession | null = this.data.session;
    const item = this.data.roster.find((row: RosterRow) => row.sampleId === event.currentTarget.dataset.sampleId);
    if (session?.status !== 'preparing' || !item || this.data.busy) return;
    const result = await wx.showModal({ title: '移出本场名单？', content: `${item.name}将从本场名单移除。`, confirmText: '移出' });
    if (!result.confirm) return;
    return this.submitPending(`remove:${item.sampleId}`, `${session.id}:${session.version}`,
      requestId => removeMeetingSample(session.id, item.sampleId, session.version, requestId));
  },
  async clearRoster() {
    const session: MeetingSession | null = this.data.session;
    if (session?.status !== 'preparing' || !session.totalCount || this.data.busy) return;
    const result = await wx.showModal({ title: '清空本场名单？', content: `将移除本场 ${session.totalCount} 款样品，会议和其他场次不受影响。`, confirmText: '清空' });
    if (!result.confirm) return;
    return this.submitPending('clear', `${session.id}:${session.version}`, requestId => clearMeetingRoster(session.id, session.version, requestId));
  },
  moveRoster(event: TapEvent) {
    const session: MeetingSession | null = this.data.session;
    const sampleId = event.currentTarget.dataset.sampleId;
    if (session?.status !== 'preparing' || !sampleId || this.data.busy) return;
    const orderedSampleIds = reorderedSampleIds(this.data.roster, sampleId, Number(event.currentTarget.dataset.delta));
    if (!orderedSampleIds) return;
    return this.submitPending('reorder', JSON.stringify({ id: session.id, version: session.version, orderedSampleIds }),
      requestId => reorderMeetingRoster(session.id, orderedSampleIds, session.version, requestId));
  },
  openStart() {
    const session: MeetingSession | null = this.data.session;
    if (!canStartMeeting(session)) {
      wx.showToast({ title: session?.status === 'preparing' ? '请先添加本场样品' : '当前状态不可开始', icon: 'none' });
      return;
    }
    this.setData({ startVisible: true, mutationError: '' });
  },
  confirmStart() {
    const session: MeetingSession | null = this.data.session;
    if (!canStartMeeting(session)) return;
    return this.submitPending('start', `${session.id}:${session.version}`, requestId => startMeeting(session.id, session.version, requestId));
  },
  renderReview(index: number) {
    const session: MeetingSession | null = this.data.session;
    if (session?.status !== 'in_progress') return;
    const view = reviewAt(session, index, this.reviewDrafts);
    if (!view) {
      this.setData({ currentReview: null, error: '本场名单为空，无法评审' });
      return;
    }
    this.reviewDrafts[view.currentReview.sampleId] = view.draft;
    this.setData(view.patch);
  },
  updateReviewDraft(patch: Partial<ReviewDraft>) {
    const item = this.data.currentReview;
    if (!item || this.data.session?.status !== 'in_progress') return;
    const next = mergeReviewDraft(item, this.reviewDrafts[item.sampleId], patch);
    this.reviewDrafts[item.sampleId] = next;
    this.setData({ reviewDecision: next.decision, reviewNote: next.note, reviewDirty: next.dirty, reviewError: '' });
    if (next.dirty) this.markUnsaved(); else if (!this.hasUnsaved()) wx.disableAlertBeforeUnload?.();
  },
  chooseReviewDecision(event: TapEvent) {
    const decision = event.currentTarget.dataset.decision;
    if (decision === 'selected' || decision === 'keep_sample' || decision === 'eliminated') this.updateReviewDraft({ decision });
  },
  inputReviewNote(event: ValueEvent) { this.updateReviewDraft({ note: event.detail.value }); },
  async changeReview(event: TapEvent) {
    const target = this.data.currentIndex + Number(event.currentTarget.dataset.delta);
    const session: MeetingSession | null = this.data.session;
    if (!session || target < 0 || target >= session.roster.length || this.data.busy) return;
    if (this.data.reviewDirty) {
      const result = await wx.showModal({ title: '本款评审尚未保存', content: '可以切换样品，草稿仅在本次页面停留期间保留。', confirmText: '继续切换' });
      if (!result.confirm) return;
    }
    this.renderReview(target);
  },
  saveReview() {
    const session: MeetingSession | null = this.data.session;
    const item = this.data.currentReview;
    const decision: MeetingDecision | null = this.data.reviewDecision;
    if (session?.status !== 'in_progress' || !item) return;
    if (!decision) {
      this.setData({ reviewError: '请选择定品、留样或淘汰' });
      return;
    }
    const input = { decision, note: String(this.data.reviewNote || '').trim(), meetingVersion: session.version, reviewVersion: item.reviewVersion };
    return this.submitPending(`review:${item.sampleId}`, JSON.stringify({ id: session.id, sampleId: item.sampleId, input }),
      requestId => saveMeetingReview(session.id, item.sampleId, input, requestId), 'reviewError');
  },
  previewReviewImage() {
    const thumb = this.data.currentReview?.thumb;
    if (thumb) wx.previewImage({ current: thumb, urls: [thumb] });
  },
  openEnd() {
    if (this.data.session?.status === 'in_progress') this.setData({ endVisible: true, mutationError: '' });
  },
  confirmFinish() {
    const session: MeetingSession | null = this.data.session;
    if (!canFinishMeeting(session)) {
      this.setData({ endVisible: false });
      wx.showToast({ title: '全部样品完成评审后才能结束', icon: 'none' });
      return;
    }
    return this.submitPending('finish', `${session.id}:${session.version}:${session.reviewedCount}`,
      requestId => finishMeeting(session.id, session.version, requestId));
  },
}));
