import { runtimeEnvironment } from '../config/env.ts';
import { createHash } from 'node:crypto';

export const APP_ID = 'wx0d1335302a36aa18';
const DEFAULT_FUNCTION_NAME = 'sencheWarehouse';
const DEFAULT_COLLECTION = 'senche_warehouse';
const DEFAULT_DOCUMENT = 'main';
export const DEFAULT_IMAGE_DIRECTORY = 'senche-warehouse/';
export function configuredTarget(env = runtimeEnvironment()) {
  return {
    functionName: env.SENCHE_WAREHOUSE_FUNCTION || DEFAULT_FUNCTION_NAME,
    collection: env.SENCHE_WAREHOUSE_COLLECTION || DEFAULT_COLLECTION,
    document: env.SENCHE_WAREHOUSE_DOCUMENT || DEFAULT_DOCUMENT,
  };
}
export const { functionName: FUNCTION_NAME, collection: COLLECTION, document: DOCUMENT } = configuredTarget();
export const memberKey = (openId: string) => createHash('sha256').update(openId).digest('hex');
export function workspaceIdFrom(env: NodeJS.ProcessEnv) {
  const configured = env.SENCHE_WORKSPACE_ID;
  if (!configured || !/^[a-f0-9]{16}$/.test(configured))
    throw new Error('SENCHE_WORKSPACE_ID must be an explicit 16-character hexadecimal workspace ID');
  // Production has one authoritative workspace, shared by CloudRun, this function and PostgreSQL.
  return configured;
}
export const WORKSPACE_ID = workspaceIdFrom(runtimeEnvironment());
// 候选核对令牌的签名密钥：生产环境必须配置；缺省派生值只在测试／隔离环境生效，其余环境关闭可信签发
export const DERIVED_SIGNING_KEY = createHash('sha256')
  .update(['senche-create-review', APP_ID, FUNCTION_NAME, COLLECTION, DOCUMENT].join('/')).digest('hex');
// 停写闸门：回滚窗口置 1 即同时挡住旧客户端与已打开的新页面建档；查询与封存照常，便于收敛原号
export const createPaused = (env: NodeJS.ProcessEnv) => (env.SENCHE_CREATE_PAUSE || '') === '1';
export const REQUEST_ID = /^[A-Za-z0-9-]{16,96}$/;
// 范围不匹配一律零写入：调用方手里的原号属于另一轮确认的账号或工作区
export const SCOPE_ERROR = { ok: false, code: 'SCOPE', message: '当前账号或工作区已变化，请重新进入页面后核对原编号' };
export function emptyWarehouse(openId: string, adminName: string) {
  return {
    members: { [memberKey(openId)]: 'admin' },
    createRequests: {},
    state: {
      version: 1.4, sequence: 100, logSequence: 0, userId: 'admin',
      users: [{ id: 'admin', name: adminName, role: 'admin', department: '样品间', active: true }],
      shelves: [{ id: 'shelf-a', name: 'A-01', area: '样品间', code: 'SHELF-A-01' }],
      samples: [], types: [], parcels: [], receipts: [], units: [], exceptions: [], logs: [], commands: {},
    },
  };
}

export function actualTarget(context: { ENV?: string }) {
  return { functionName: FUNCTION_NAME, envId: context.ENV || '', collection: COLLECTION, document: DOCUMENT };
}
