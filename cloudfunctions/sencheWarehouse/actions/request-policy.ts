import { productionTarget } from '@senche/constants';
import { APP_ID } from './warehouse-target.ts';
import { readActions, writeActions } from '../membership.js';

export const ADMIN_URL = productionTarget.adminUrl;
export const PHONE_ADMIN_ACTIONS = new Set(['listPhoneAllowlist', 'grantPhoneAccess', 'revokePhoneAccess']);
export const WORKFLOW_ACTIONS = new Set(['workflow.getDraft', 'workflow.saveDraft', 'workflow.publish',
  'workflow.start', 'workflow.getInstance', 'workflow.getDatasetRows', 'workflow.getProgress', 'workflow.getRuntime', 'workflow.complete']);
export const ONSITE_ACTIONS = new Set(['onsite.getRuntime', 'onsite.apply', 'onsite.getResult']);
export const ONSITE_MANAGEMENT = new Set(['onsite.listReleases', 'onsite.saveDraft', 'onsite.publish', 'onsite.activate']);
const WEB_ACTIONS = new Set([...PHONE_ADMIN_ACTIONS, 'webDemoLogin', 'webLogin', 'webLogout', 'getMembershipAdmin', 'revokeInvite',
  'reviewMembership', 'setMemberActive', 'addUser', 'getSnapshot', 'getSample', 'saveSample', 'deleteSample',
  'maintainCategory', 'maintainShelf', 'getCreateRequestResult', 'sealCreateRequest', 'previewSampleExport', 'exportSamplesXlsx',
  ...WORKFLOW_ACTIONS, ...ONSITE_MANAGEMENT]);
export const webDenied = () => ({ ok: false, code: 'WEB_SESSION', message: '网页登录已失效，请在小程序成员管理重新领取登录码' });
export const CREATE_READ = 'getCreateRequestResult';
export const CREATE_SEAL = 'sealCreateRequest';
export const CREATE_REVIEW = 'reviewCreate';
export const PHOTO_RESERVE = 'reserveSamplePhoto';
export const PHOTO_FINALIZE = 'finalizeSamplePhoto';
// 发码按需补齐：有码即返回且不写库，缺码才在自己那一段 CAS 里提交
export const SAMPLE_QR = 'getOrCreateSampleQr';
export const TRACKING_QUERY = 'queryTracking';
export const EXPORT_READ = 'previewSampleExport';
export const EXPORT_FILE = 'exportSamplesXlsx';
const READS = new Set([EXPORT_READ, EXPORT_FILE, 'getSampleSheet', 'getSnapshot', 'getSample', 'resolveCode', 'getTarget', 'receiptResult', CREATE_READ, CREATE_REVIEW]);
// 封存、发码与物流查询列在 WRITES 只为通过动作白名单：三者自带 CAS 分支，不进入通用提交块
export const WRITES = new Set([
  'saveSample', 'deleteSample', 'shipSample', 'receiveSamples', 'disposeUnits',
  'openException', 'addExceptionNote', 'addSampleNote', 'resolveException', 'openUnclaimedParcel',
  'linkParcelException', 'receiveLateArrival', 'shelveLateUnit', 'correctLateUnit', 'addUser', 'handoverUser', 'logScan', 'recordCameraScan', 'updateType', 'setPresentationMode', 'setSensitiveLock', 'setNumberPrefix', 'maintainCategory', 'maintainShelf', CREATE_SEAL, SAMPLE_QR, TRACKING_QUERY,
]);
export const DETAIL_WRITE_ARITY = new Map([
  ['addSampleNote', 2], ['disposeUnits', 5], ['openException', 2], ['addExceptionNote', 2], ['resolveException', 2],
  ['receiveLateArrival', 2], ['shelveLateUnit', 3], ['correctLateUnit', 4],
]);
export const validOpenId = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{20,128}$/.test(value);

type ClientTarget = Record<string, unknown> & { functionName?: string; sourceSha?: string };
type RouteInput = {
  web?: { credential?: unknown };
  APPID: string;
  OPENID: string;
  action: string;
  args: unknown[];
  env: NodeJS.ProcessEnv;
  demoRelease?: ClientTarget;
  validStorage: boolean;
  directPhotoUpload: boolean;
  sourceSha?: unknown;
  target: () => ClientTarget;
  allowLegacyEnrollment: boolean;
};
export function routeRequest({ web, APPID, OPENID, action, args, env, demoRelease, validStorage, directPhotoUpload, sourceSha, target, allowLegacyEnrollment }: RouteInput) {
  const stagingPhoto = action === PHOTO_RESERVE || action === PHOTO_FINALIZE;
  if (!web && (APPID !== APP_ID || !validOpenId(OPENID))) {
    return { result: { ok: false, code: 'IDENTITY', message: '微信身份校验失败' } };
  }
  const webEnabled = (env.SENCHE_ADMIN_URL ?? (demoRelease?.functionName === 'sencheWarehouseDemo' ? ADMIN_URL : '')) === ADMIN_URL;
  if (web && action === 'webDemoLogin') return { result: webDenied() };
  if (web && (!webEnabled || !WEB_ACTIONS.has(action) || !Array.isArray(args) ||
      typeof web.credential !== 'string' || !/^[a-f0-9]{32,64}$/.test(web.credential))) return { result: webDenied() };
  if (demoRelease) {
    const actual = target();
    if (!validStorage || sourceSha !== demoRelease.sourceSha ||
      ['appId', 'envId', 'functionName', 'collection', 'document', 'imageDirectory', 'sourceSha']
        .some((key) => actual[key] !== demoRelease[key])) {
      return { result: { ok: false, code: 'TARGET', message: '演示仓库版本或云端目标不一致，请联系管理员' } };
    }
    // Native identity is sufficient for a release check; no membership or warehouse data is returned.
    if (!web && action === 'checkRelease') {
      return { result: { ok: true, data: directPhotoUpload ? { ...actual, directPhotoUpload: true } : actual } };
    }
  }
  if (action === 'identity' && allowLegacyEnrollment) return { result: { ok: true, data: OPENID } };
  if ((!READS.has(action) && !WRITES.has(action) && !readActions.has(action) && !writeActions.has(action) && !WORKFLOW_ACTIONS.has(action)
    && !ONSITE_ACTIONS.has(action) && !(web && ONSITE_MANAGEMENT.has(action))
    && !(web && (['webLogin', 'webLogout'].includes(action) || PHONE_ADMIN_ACTIONS.has(action))) && !(webEnabled && action === 'issueWebLogin' && !web)
    && action !== 'uploadImage' && action !== 'uploadSampleSheet' && !stagingPhoto) || !Array.isArray(args)) {
    return { result: { ok: false, code: 'ACTION', message: '不支持此操作' } };
  }
  if (['addUser', 'handoverUser'].includes(action) && !allowLegacyEnrollment && !(web && action === 'addUser')) {
    return { result: { ok: false, code: 'ACTION', message: '请通过人员管理办理' } };
  }
  const projectedRead = ['getSnapshot', 'getSample', CREATE_READ, CREATE_REVIEW].includes(action) ||
      ([PHOTO_RESERVE, PHOTO_FINALIZE].includes(action) && args?.[1] === '') ||
      (action === 'uploadSampleSheet' && args?.[3] === '');
  return { projectedRead, webEnabled, stagingPhoto };
}
