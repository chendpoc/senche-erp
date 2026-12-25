const server = require('./server-api');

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

function withThumb<T extends { cover?: string; photoUrls?: Record<string, string> }>(row: T) {
  return { ...row, thumb: row.cover && row.photoUrls?.[row.cover] || '' };
}

export async function listMeetingOwners(): Promise<{ id: string; name: string }[]> {
  return (await server.callAction('meetings.owners.list', [{}])).rows;
}

export async function listMeetings(query: MeetingListQuery): Promise<MeetingListResult> {
  return { ...await server.callAction('meetings.list', [query]), availability: 'ready' };
}

export async function getMeetingSession(id: string): Promise<MeetingSessionResult> {
  const { rows, ...summary } = await server.callAction('meetings.get', [{ id }]);
  return { session: { ...summary, roster: rows.map(withThumb) }, availability: 'ready' };
}

export async function getMeetingHistory(id: string): Promise<MeetingHistoryResult> {
  const { session } = await getMeetingSession(id);
  return { meeting: session, reviews: session?.roster || [], availability: 'ready' };
}

export async function searchMeetingCandidates(query: MeetingCandidateQuery): Promise<MeetingCandidateResult> {
  const { meetingId, ...filter } = query;
  const result = await server.callAction('meetings.candidates.list', [{ id: meetingId, ...filter }]);
  return { ...result, rows: result.rows.map(withThumb), availability: 'ready' };
}

export function createMeeting(input: MeetingDraft, requestId: string): Promise<MeetingMutation> {
  return server.callAction('meetings.create', [input, requestId]);
}

export function updateMeeting(
  id: string,
  input: MeetingDraft,
  version: number,
  requestId: string,
): Promise<MeetingMutation> {
  return server.callAction('meetings.update', [{ id, ...input, version }, requestId]);
}

export function cancelMeeting(id: string, version: number, requestId: string): Promise<MeetingMutation> {
  return server.callAction('meetings.cancel', [{ id, version }, requestId]);
}

export function addMeetingSamples(
  id: string,
  sampleIds: string[],
  version: number,
  requestId: string,
): Promise<MeetingMutation> {
  return server.callAction('meetings.add', [{ id, sampleIds, version }, requestId]);
}

export function removeMeetingSample(
  id: string,
  sampleId: string,
  version: number,
  requestId: string,
): Promise<MeetingMutation> {
  return server.callAction('meetings.remove', [{ id, sampleId, version }, requestId]);
}

export function clearMeetingRoster(
  id: string,
  version: number,
  requestId: string,
): Promise<MeetingMutation> {
  return server.callAction('meetings.clear', [{ id, version }, requestId]);
}

export function reorderMeetingRoster(
  id: string,
  orderedSampleIds: string[],
  version: number,
  requestId: string,
): Promise<MeetingMutation> {
  return server.callAction('meetings.reorder', [{ id, sampleIds: orderedSampleIds, version }, requestId]);
}

export function startMeeting(id: string, version: number, requestId: string): Promise<MeetingMutation> {
  return server.callAction('meetings.start', [{ id, version }, requestId]);
}

export function saveMeetingReview(
  id: string,
  sampleId: string,
  input: {
    decision: MeetingDecision;
    note: string;
    meetingVersion: number;
    reviewVersion: number | null;
  },
  requestId: string,
): Promise<MeetingReviewMutation> {
  return server.callAction('meetings.review', [{ id, sampleId, ...input, version: input.meetingVersion }, requestId]);
}

export function finishMeeting(id: string, version: number, requestId: string): Promise<MeetingMutation> {
  return server.callAction('meetings.finish', [{ id, version }, requestId]);
}
