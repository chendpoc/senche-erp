import type { TransactionContext } from './database.mts';

export async function assertDatabaseWorkspace(tx: TransactionContext, workspaceId: string) {
  const match = await tx.query('SELECT 1 FROM gateway_workspace WHERE singleton AND workspace_id=$1', [workspaceId]);
  if (match.rowCount !== 1) throw new Error('PostgreSQL workspace binding mismatch');
}

export async function bindDatabaseWorkspace(tx: TransactionContext, workspaceId: string) {
  if (!/^[0-9a-f]{16}$/.test(workspaceId)) throw new Error('Invalid workspace ID');
  await tx.query('INSERT INTO gateway_workspace (workspace_id) VALUES ($1) ON CONFLICT (singleton) DO NOTHING', [workspaceId]);
  await assertDatabaseWorkspace(tx, workspaceId);
}
