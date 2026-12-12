import type { Pool } from 'pg';
import { transaction } from '../../packages/database/src/database.ts';
import { invitationAdmin, nativeAuth } from '../../packages/database/src/native-auth.ts';

export async function inviteNativeUser(
  pool: Pool,
  input: {
    id: string;
    name: string;
    openId: string;
    appId: string;
    workspace: string;
    roleIds: string[];
    deptId?: string;
  },
) {
  return transaction(pool, async (tx) => {
    await tx.query('INSERT INTO sys_user(id,name,dept_id,status) VALUES($1,$2,$3,\'active\')', [
      input.id,
      input.name,
      input.deptId ?? 'root',
    ]);
    for (const [index, roleId] of input.roleIds.entries()) {
      await tx.query('INSERT INTO sys_user_role(id,user_id,role_id) VALUES($1,$2,$3)', [
        input.id + ':role:' + index,
        input.id,
        roleId,
      ]);
    }
    const invitation = await invitationAdmin(
      tx,
      { userId: 'system-bootstrap', clientScope: 'web' },
      'create',
      { user_id: input.id },
      input.workspace,
    );
    const session = await nativeAuth(
      tx,
      'auth.inviteRedeem',
      [invitation.code],
      { client: 'miniprogram', appId: input.appId, openId: input.openId },
      input.workspace,
    );
    if (!session.ok) throw new Error('Native fixture admission failed: ' + session.code);
    return session.data;
  });
}
