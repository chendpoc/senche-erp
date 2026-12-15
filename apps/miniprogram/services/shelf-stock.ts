// The server groups current units by shelf. Older snapshots contain individual units.
type StockRow = { shelfId?: string; quantity: number; receivedAt?: string; shelfName?: string };
type StockSource = {
  stockByShelf?: StockRow[];
  units?: (Omit<StockRow, 'quantity'> & { status: string })[];
};

function shelfStock(sample: StockSource, shelfId?: string): StockRow[] {
  const groups = sample.stockByShelf ?? (sample.units || [])
    .filter(unit => unit.status === 'stored')
    .map(unit => ({ ...unit, quantity: 1 }));
  return groups.filter(item => item.shelfId && item.quantity > 0 && (!shelfId || item.shelfId === shelfId));
}

module.exports = { shelfStock };
