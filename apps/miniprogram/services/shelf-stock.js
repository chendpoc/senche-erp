// The server groups current units by shelf. Older snapshots contain individual units.
function shelfStock(sample, shelfId) {
  const groups = sample.stockByShelf ?? (sample.units || [])
    .filter(unit => unit.status === 'stored')
    .map(unit => ({ ...unit, quantity: 1 }));
  return groups.filter(item => item.shelfId && item.quantity > 0 && (!shelfId || item.shelfId === shelfId));
}

module.exports = { shelfStock };
