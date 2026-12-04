type Revision = { revision: number };
type FlowPayload = Revision & { payload: string };
type TransactionDocument = {
  get(): Promise<{ data: Revision | null }>;
  update(options: { data: Revision | FlowPayload }): Promise<{ stats: { updated: number } }>;
};
type Transaction = { collection(name: string): { doc(id: string): TransactionDocument } };
type Database = { runTransaction(callback: (transaction: Transaction) => Promise<boolean>): Promise<boolean> };

export function createApprovalCommit(database: Database, warehouseCollection: string, warehouseDocument: string,
  flowCollection: string) {
  return async (key: string, expectedRevision: number, next: FlowPayload, expectedWarehouseRevision: number) => {
    try {
      return await database.runTransaction(async transaction => {
        const warehouse = transaction.collection(warehouseCollection).doc(warehouseDocument);
        const flow = transaction.collection(flowCollection).doc(key);
        const currentWarehouse = await warehouse.get();
        const currentFlow = await flow.get();
        if (currentWarehouse.data?.revision !== expectedWarehouseRevision || currentFlow.data?.revision !== expectedRevision) return false;

        // Touch the same revision all warehouse writers compare so revocation and approval cannot both use the old snapshot.
        const warehouseWrite = await warehouse.update({ data: { revision: expectedWarehouseRevision + 1 } });
        const flowWrite = await flow.update({ data: next });
        if (warehouseWrite.stats.updated !== 1 || flowWrite.stats.updated !== 1) throw new Error('Incomplete approval transaction');
        return true;
      });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'DATABASE_TRANSACTION_CONFLICT') return false;
      throw error;
    }
  };
}
