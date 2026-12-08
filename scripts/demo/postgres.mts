import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createPool, transaction } from '../../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { createGateway, provisionGatewayAdmin } from '../../cloudfunctions/sencheWarehouse/postgres/gateway.mts';
import { assertDatabaseWorkspace } from '../../cloudfunctions/sencheWarehouse/postgres/workspace.mts';

import {approvedDemoWorkspaceId,loadPermissions} from '../../cloudfunctions/sencheWarehouse/postgres/rbac-access.mts';

const require = createRequire(import.meta.url);
const { phoneNumberFields } = require('../../cloudfunctions/sencheWarehouse/membership.js');
const approved = {
  appId: 'wx0d1335302a36aa18', envId: 'senche-erp-env-d2gpc6fa34f0b10e2',
  functionName: 'sencheWarehouseDemo', collection: 'senche_demo_warehouse', document: 'demo-20261123',
  imageDirectory: 'senche-demo/20261123/',
};
export function checkTarget(config: Record<string, string>) {
  if (!config || Object.entries(approved).some(([key, value]) => config[key] !== value)) {
    throw new Error('仅支持已经核准的专用演示仓');
  }
}
export const demoWorkspaceId = createHash('sha256').update(JSON.stringify([
  approved.appId, approved.envId, approved.functionName, approved.collection, approved.document,
])).digest('hex').slice(0, 16);

export type WarehouseDoc = { _id: string; revision: number; payload: string; bootstrapOpenId?: string; bootstrapName?: string };

export function demoSession(pool: ReturnType<typeof createPool>) {
  checkTarget(JSON.parse(readFileSync(new URL('../../config/demo-target.json', import.meta.url), 'utf8')));
  if(demoWorkspaceId!==approvedDemoWorkspaceId)throw new Error('专用演示目标和导出审批策略不一致');
  const gateway = createGateway(pool, demoWorkspaceId);
  return {
    run: gateway.run,
    async read(): Promise<WarehouseDoc> {
      const doc = await gateway.readWarehouse();
      if (!doc) throw new Error('专用演示仓尚未初始化');
      return { _id: approved.document, revision: doc.revision, payload: doc.payload };
    },
    async commit(doc: WarehouseDoc, payload: string) {
      if (!await gateway.commitWarehouse(doc.revision, payload)) throw new Error('仓库版本已变，请重新预览');
    },
    async exportAccess(memberId:string) {
      return transaction(pool,async tx=>{
        await assertDatabaseWorkspace(tx,demoWorkspaceId);
        const eligible=await tx.query(`SELECT 1 FROM sys_user u JOIN sys_user_role ur ON ur.user_id=u.id
          JOIN sys_role r ON r.id=ur.role_id JOIN sys_role_menu rm ON rm.role_id=r.id
          JOIN sys_menu m ON m.id=rm.menu_id WHERE u.id=$1 AND u.status='active'
          AND m.id='sample:export:xlsx' AND m.client_scope IN ('both','miniprogram')
          AND u.deleted_at IS NULL AND ur.deleted_at IS NULL AND r.deleted_at IS NULL
          AND rm.deleted_at IS NULL AND m.deleted_at IS NULL LIMIT 1`,[memberId]);
        return {eligible:eligible.rowCount===1,effective:(await loadPermissions(tx,memberId,'miniprogram')).includes('sample:export:xlsx')};
      });
    },
    async isBound() {
      return transaction(pool, async tx => {
        const result = await tx.query('SELECT 1 FROM gateway_workspace WHERE singleton');
        if (!result.rowCount) return false;
        await assertDatabaseWorkspace(tx, demoWorkspaceId);
        return true;
      });
    },
    async provision(openid: string, phone: string, secret: string) {
      if (!/^[A-Za-z0-9_-]{20,128}$/.test(openid) || !/^1[3-9]\d{9}$/.test(phone) || secret.length < 32) {
        throw new Error('初始管理员微信身份、手机号或绑定密钥无效');
      }
      const { phoneHmac, phoneMasked } = phoneNumberFields(phone, secret);
      return provisionGatewayAdmin(pool, {
        identityDigest: createHash('sha256').update(openid).digest('hex'),
        phoneHmac, maskedPhone: phoneMasked,
      }, demoWorkspaceId);
    },
  };
}

export async function withDemoSession<T>(operation: (session: ReturnType<typeof demoSession>) => Promise<T>) {
  const url = process.env.SENCHE_DEMO_DATABASE_URL;
  if (!url) throw new Error('缺少专用演示库 SENCHE_DEMO_DATABASE_URL');
  const pool = createPool({ DATABASE_URL: url });
  try {
    const session = demoSession(pool);
    return await session.run(() => operation(session));
  } finally { await pool.end(); }
}
