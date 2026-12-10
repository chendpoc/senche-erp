"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseApiResponse = parseApiResponse;
exports.withPagedList = withPagedList;
// Each transport owns its session policy and the diagnostic fields attached to errors.
function parseApiResponse(envelope, onFailure) {
    return envelope.ok ? envelope.data : onFailure(envelope);
}
async function withPagedList(read, current) {
    const rows = [];
    for (let page = 1;; page++) {
        const result = await read(page);
        if (current && !current())
            return [];
        rows.push(...result.rows);
        if (!result.hasMore)
            return rows;
    }
}
