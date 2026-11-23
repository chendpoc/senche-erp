const { maskText } = require('./redact');

const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})$/;
const MAX_DESCRIPTION = 200;
const MAX_EVENTS = 100;

// 供应商按北京时间返回不带时区的本地时间；统一补 +08:00 后输出带时区的 ISO 8601。
function toIso(local) {
  const match = LOCAL_TIME.exec(String(local || '').trim());
  if (!match) return '';
  const [, year, month, day, hour, minute, second] = match;
  if (Number(month) < 1 || Number(month) > 12) return '';
  if (Number(day) < 1 || Number(day) > 31) return '';
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return '';
  return `${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`;
}

// 轨迹节点：丢弃时间或文本不可用的渠道数据，按「时刻＋文本」去重，倒序后截断。
function normalizeEvents(rawEvents, trackingNo) {
  const seen = new Set();
  const events = [];
  (Array.isArray(rawEvents) ? rawEvents : []).forEach((item) => {
    const occurredAt = toIso(item && item.time);
    const description = maskText(item && item.description, trackingNo).replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION);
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

module.exports = { normalizeEvents, toIso };
