import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';

dayjs.extend(utc);

export function addUtcDays(value: string, days: number): string | null {
  const date = dayjs.utc(value + 'T00:00:00Z').add(days, 'day');
  return date.isValid() ? date.format('YYYY-MM-DD') : null;
}

export function formatLocalDateTime(date: Date): string {
  return dayjs(date).format('YYYY-MM-DD HH:mm:ss');
}

function beijing(value: string | number) {
  const date = dayjs.utc(value).add(8, 'hour');
  if (!date.isValid()) throw new RangeError('Invalid time value');
  return date;
}

export function formatBeijingDateTime(value: string | number): string {
  return beijing(value).format('YYYY-MM-DD HH:mm:ss');
}

export function formatBeijingFileTimestamp(value: string | number): string {
  return beijing(value).format('YYYYMMDDHHmmss');
}

export function parseBeijingWallDate(text: string): Date {
  const normalized = text.replace(' ', 'T');
  const hasZone = /(Z|[+-]\d{2}:\d{2})$/i.test(normalized);
  const date = hasZone ? dayjs(normalized).utc().add(8, 'hour') : dayjs.utc(normalized);
  return date.toDate();
}
