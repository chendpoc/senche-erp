/** Format the UTC calendar date, independent of the host time zone. */
export function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && formatUtcDate(date) === value;
}
