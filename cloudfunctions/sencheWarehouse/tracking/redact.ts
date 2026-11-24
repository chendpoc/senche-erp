import type { Diagnostics, DiagnosticsInput, RedactModule } from './types.ts';

// 脱敏工具：轨迹文本、运单号和日志诊断字段都经过这里，避免把完整单号或手机号写进日志或回包。
const MOBILE = /1[3-9]\d{9}/g;

function maskPhones(value: unknown): string {
  return String(value || '').replace(MOBILE, (match) => match.slice(0, 3) + '****' + match.slice(-4));
}

function maskTracking(trackingNo: unknown): string {
  const value = String(trackingNo || '').trim().replace(/\s/g, '').toUpperCase();
  if (!value) return '';
  if (value.length < 6) return '*'.repeat(Math.max(value.length, 4));
  return value.slice(0, 3) + '****' + value.slice(-2);
}

// 轨迹原文里可能出现完整单号或手机号，先按本次查询的单号替换，再清理手机号。
function maskText(value: unknown, trackingNo: unknown): string {
  let text = String(value || '');
  const tracking = String(trackingNo || '').trim().replace(/\s/g, '');
  if (tracking.length >= 6) {
    const escaped = tracking.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(escaped, 'gi'), maskTracking(tracking));
  }
  return maskPhones(text);
}

// 日志只保留白名单字段：不含原始报文、核验手机号、供应商文案和完整单号。
function sanitizeDiagnostics(input: DiagnosticsInput = {}): Diagnostics {
  return {
    provider: String(input.provider || ''),
    carrier: String(input.carrier || ''),
    trackingNo: maskTracking(input.trackingNo),
    requestId: String(input.requestId || ''),
    outcome: String(input.outcome || ''),
    status: String(input.status || ''),
    code: String(input.code || ''),
    providerCode: String(input.providerCode || ''),
    eventCount: Number.isSafeInteger(input.eventCount) ? Number(input.eventCount) : 0,
    durationMs: Math.max(0, Math.round(Number(input.durationMs) || 0)),
  };
}

const api: RedactModule = { maskPhones, maskTracking, maskText, sanitizeDiagnostics };

module.exports = api;
