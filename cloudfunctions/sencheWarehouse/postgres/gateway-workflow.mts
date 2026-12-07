import { createHash } from 'node:crypto';
type Published = { version: number };
type Document = {
  revision: number;
  state:
    | { draft: unknown; published: Published | null }
    | { sampleId: string; templateVersion: number; status: string };
  receipts: unknown[];
};
import type { TransactionContext } from './database.mts';

type Query = <T>(op: (tx: TransactionContext) => Promise<T>) => Promise<T>;
type Guard = (op: (tx: TransactionContext) => Promise<boolean>, expected?: number) => Promise<boolean>;
export function createWorkflowStore(workspace: string, query: Query, guard: Guard) {
  const template = createHash('sha256')
    .update(JSON.stringify([workspace, 'template', '']))
    .digest('hex');
  async function save(key: string, version: number, next: Document, warehouseRevision?: number) {
    return guard(async (tx) => {
      let result;
      const state = next.state;
      const receipts = JSON.stringify(next.receipts);
      if ('published' in state) {
        if (key !== template) throw new Error('Unexpected template key');
        const draft = JSON.stringify(state);
        result =
          version === 0
            ? await tx.query(
                'INSERT INTO wf_definition (id,name,draft,command_receipts) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
                [key, workspace, draft, receipts],
              )
            : await tx.query(
                'UPDATE wf_definition SET draft=$1,command_receipts=$2,version=version+1,updated_at=now() WHERE id=$3 AND version=$4',
                [draft, receipts, key, version],
              );
        if (result.rowCount !== 1) return false;
        const published = state.published;
        if (published)
          await tx.query(
            'INSERT INTO wf_definition_version (id,definition_id,number,snapshot) VALUES ($1,$2,$3,$4) ON CONFLICT (definition_id,number) DO NOTHING',
            [template + '/' + published.version, template, published.version, JSON.stringify(published)],
          );
      } else {
        const body = JSON.stringify(state);
        result =
          version === 0
            ? await tx.query(
                'INSERT INTO wf_instance (id,sample_id,definition_version_id,status,state,command_receipts) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
                [key, state.sampleId, template + '/' + state.templateVersion, state.status, body, receipts],
              )
            : await tx.query(
                'UPDATE wf_instance SET status=$1,state=$2,command_receipts=$3,version=version+1,updated_at=now() WHERE id=$4 AND version=$5',
                [state.status, body, receipts, key, version],
              );
      }
      return result.rowCount === 1;
    }, warehouseRevision);
  }
  return {
    read: (key: string) =>
      query(async (tx) => {
        const sql =
          key === template
            ? 'SELECT version AS revision,draft AS state,command_receipts AS receipts FROM wf_definition WHERE id=$1 AND deleted_at IS NULL'
            : 'SELECT version AS revision,state,command_receipts AS receipts FROM wf_instance WHERE id=$1 AND deleted_at IS NULL';
        return (await tx.query<Document>(sql, [key])).rows[0] ?? null;
      }),
    insert: (key: string, next: Document) => save(key, 0, next),
    update: save,
    updateApproval: save,
  };
}
