const { emptyRows, pendingRequest } = require('./ui-request');

export type Availability = 'ready' | 'unsupported';
export type MeetingStatus = 'preparing' | 'in_progress' | 'finished';
export type MeetingDecision = 'selected' | 'keep_sample' | 'eliminated';

export interface MeetingSummary {
  id: string;
  name: string;
  status: MeetingStatus;
  scheduledAt: string;
  ownerId: string;
  ownerName: string;
  note: string;
  totalCount: number;
  reviewedCount: number;
  version: number;
}

export interface MeetingRosterItem {
  sampleId: string;
  name: string;
  code: string;
  categoryName: string;
  thumb: string;
  sortOrder: number;
  qualificationStatus: string;
  spec: string;
  price: string;
  sellingPoints: string;
  supplierRiskStatus: string;
  supplierReviewStatus: string;
  decision: MeetingDecision | null;
  note: string;
  reviewVersion: number | null;
  reviewerName: string;
  reviewedAt: string | null;
}

export interface MeetingSession extends MeetingSummary {
  roster: MeetingRosterItem[];
  startedAt: string | null;
  finishedAt: string | null;
}

export type MeetingDraft = Pick<MeetingSummary, 'name' | 'scheduledAt' | 'ownerId' | 'note'>;

export interface MeetingMutation {
  id: string;
  version: number;
  status?: MeetingStatus;
  totalCount?: number;
  reviewedCount?: number;
}

export interface MeetingReviewMutation {
  id: string;
  sampleId: string;
  decision: MeetingDecision;
  note: string;
  reviewVersion: number;
  reviewedCount: number;
}

export interface MeetingListQuery {
  search?: string;
  status?: MeetingStatus;
  page: number;
  pageSize: number;
}

export interface MeetingListResult {
  rows: MeetingSummary[];
  total: number | null;
  hasMore: boolean;
  page: number;
  pageSize: number;
  availability: Availability;
}

export interface MeetingSessionResult {
  session: MeetingSession | null;
  availability: Availability;
}

export interface MeetingHistoryResult {
  meeting: MeetingSummary | null;
  reviews: MeetingRosterItem[];
  availability: Availability;
}

export interface MeetingCandidateQuery {
  meetingId: string;
  keyword: string;
  page: number;
  pageSize: number;
}

export interface MeetingCandidate {
  sampleId: string;
  name: string;
  code: string;
  categoryName: string;
  thumb: string;
  added: boolean;
  eligibility: string;
}

export interface MeetingCandidateResult {
  rows: MeetingCandidate[];
  hasMore: boolean;
  availability: Availability;
}

export function listMeetings(query: MeetingListQuery): Promise<MeetingListResult> {
  return Promise.resolve({
    ...emptyRows<MeetingSummary>(),
    page: query.page,
    pageSize: query.pageSize,
    availability: 'unsupported',
  });
}

export function getMeetingSession(_id: string): Promise<MeetingSessionResult> {
  return Promise.resolve({ session: null, availability: 'unsupported' });
}

export function getMeetingHistory(_id: string): Promise<MeetingHistoryResult> {
  return Promise.resolve({ meeting: null, reviews: [], availability: 'unsupported' });
}

export function searchMeetingCandidates(_query: MeetingCandidateQuery): Promise<MeetingCandidateResult> {
  return Promise.resolve({ rows: [], hasMore: false, availability: 'unsupported' });
}

export function createMeeting(_input: MeetingDraft, _requestId: string): Promise<MeetingMutation> {
  return pendingRequest('产品会新建');
}

export function updateMeeting(
  _id: string,
  _input: MeetingDraft,
  _version: number,
  _requestId: string,
): Promise<MeetingMutation> {
  return pendingRequest('产品会编辑');
}

export function cancelMeeting(_id: string, _version: number, _requestId: string): Promise<MeetingMutation> {
  return pendingRequest('产品会取消');
}

export function addMeetingSamples(
  _id: string,
  _sampleIds: string[],
  _version: number,
  _requestId: string,
): Promise<MeetingMutation> {
  return pendingRequest('产品会添加样品');
}

export function removeMeetingSample(
  _id: string,
  _sampleId: string,
  _version: number,
  _requestId: string,
): Promise<MeetingMutation> {
  return pendingRequest('产品会移除样品');
}

export function clearMeetingRoster(
  _id: string,
  _version: number,
  _requestId: string,
): Promise<MeetingMutation> {
  return pendingRequest('产品会清空名单');
}

export function reorderMeetingRoster(
  _id: string,
  _orderedSampleIds: string[],
  _version: number,
  _requestId: string,
): Promise<MeetingMutation> {
  return pendingRequest('产品会名单排序');
}

export function startMeeting(_id: string, _version: number, _requestId: string): Promise<MeetingMutation> {
  return pendingRequest('产品会开始');
}

export function saveMeetingReview(
  _id: string,
  _sampleId: string,
  _input: {
    decision: MeetingDecision;
    note: string;
    meetingVersion: number;
    reviewVersion: number | null;
  },
  _requestId: string,
): Promise<MeetingReviewMutation> {
  return pendingRequest('产品会评审保存');
}

export function finishMeeting(_id: string, _version: number, _requestId: string): Promise<MeetingMutation> {
  return pendingRequest('产品会结束');
}
