import type { EventsModule, RedactModule, TrackingEvent } from './types.ts';

const { maskText } = require('./redact.ts') as RedactModule;

const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})$/;
const MAX_DESCRIPTION = 200;
const MAX_EVENTS = 100;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const isLeapYear = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const daysInMonth = (year: number, month: number) => (month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]);

// 供应商按北京时间返回不带时区的本地时间；统一补 +08:00 后输出带时区的 ISO 8601。
// 日期按真实日历校验：2 月 30 日、4 月 31 日、非闰年 2 月 29 日都不是可用时间，节点整条丢弃，
// 不能只按「1–31」放行后拼出一个不存在的时刻。
function toIso(local: unknown): string {
  const match = LOCAL_TIME.exec(String(local || '').trim());
  if (!match) return '';
  const [, year, month, day, hour, minute, second] = match;
  const monthValue = Number(month);
  const dayValue = Number(day);
  if (monthValue < 1 || monthValue > 12) return '';
  if (dayValue < 1 || dayValue > daysInMonth(Number(year), monthValue)) return '';
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return '';
  return `${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`;
}

// 轨迹节点：丢弃时间或文本不可用的渠道数据，按「时刻＋文本」去重，倒序后截断。
function normalizeEvents(rawEvents: unknown, trackingNo: unknown): TrackingEvent[] {
  const seen = new Set<string>();
  const events: TrackingEvent[] = [];
  (Array.isArray(rawEvents) ? rawEvents : []).forEach((item: unknown) => {
    const source = (item || {}) as { time?: unknown; description?: unknown };
    const occurredAt = toIso(source.time);
    const description = maskText(source.description, trackingNo).replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION);
    if (!occurredAt || !description) return;
    const key = occurredAt + '\u0000' + description;
    if (seen.has(key)) return;
    seen.add(key);
    events.push({ occurredAt, description });
  });
  events.sort((a, b) => {
    if (a.occurredAt < b.occurredAt) return 1;
    if (a.occurredAt > b.occurredAt) return -1;
    return 0;
  });
  return events.slice(0, MAX_EVENTS);
}

const api: EventsModule = { normalizeEvents, toIso };

module.exports = api;
