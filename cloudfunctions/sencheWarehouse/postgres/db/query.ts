/** Fetch one extra row to detect another page without a separate COUNT. */
export function pageWindow(page: number, pageSize: number): [limit: number, offset: number] {
  return [pageSize + 1, (page - 1) * pageSize];
}

export function paginate<T>(rows: T[], pageSize: number) {
  return { rows: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
}

export function assertVersionMatch(current: number, expected: number, onMismatch: () => never) {
  if (current !== expected) onMismatch();
}
