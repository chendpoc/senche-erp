"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatUtcDate = formatUtcDate;
exports.isCalendarDate = isCalendarDate;
/** Format the UTC calendar date, independent of the host time zone. */
function formatUtcDate(date) {
    return date.toISOString().slice(0, 10);
}
function isCalendarDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
        return false;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && formatUtcDate(date) === value;
}
