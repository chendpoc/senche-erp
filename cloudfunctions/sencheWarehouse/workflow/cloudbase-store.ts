import type { Document, WorkflowStore } from './service.ts';

type Row = { _id: string; revision: number; payload: string };
type PayloadRecord = Omit<Row, '_id'>;
type UpdateApproval = (key: string, expectedRevision: number, record: PayloadRecord, expectedWarehouseRevision: number) => Promise<boolean>;
type Collection = {
  where(filter: { _id: string; revision?: number }): {
    limit(count: number): { get(): Promise<{ data: Row[] }> };
    update(options: { data: Omit<Row, '_id'> }): Promise<{ stats: { updated: number } }>;
  };
  add(options: { data: Row }): Promise<unknown>;
};

export function createCloudbaseWorkflowStore(collection: Collection, updateApproval?: UpdateApproval): WorkflowStore {
  const read = async (key: string) => {
    const { data: [row] } = await collection.where({ _id: key }).limit(1).get();
    if (!row) return null;
    const document = JSON.parse(row.payload) as Document;
    if (!Number.isSafeInteger(row.revision) || document.revision !== row.revision || !document.state
      || !Array.isArray(document.receipts)) throw new Error('Invalid workflow document');
    return document;
  };
  const payload = (record: Document) => ({ revision: record.revision, payload: JSON.stringify(record) });
  return {
    read,
    async insert(key, record) {
      try {
        await collection.add({ data: { _id: key, ...payload(record) } });
        return true;
      } catch (error) {
        if (await read(key)) return false;
        throw error;
      }
    },
    async update(key, expectedRevision, record) {
      const { stats } = await collection.where({ _id: key, revision: expectedRevision }).update({ data: payload(record) });
      return stats.updated === 1;
    },
    ...(updateApproval ? {
      updateApproval: (key: string, expectedRevision: number, record: Document, expectedWarehouseRevision: number) =>
        updateApproval(key, expectedRevision, payload(record), expectedWarehouseRevision),
    } : {}),
  };
}
