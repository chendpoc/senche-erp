"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withAuthGuard = withAuthGuard;
exports.withSubmitLock = withSubmitLock;
exports.beginPageRead = beginPageRead;
exports.cancelPageRead = cancelPageRead;
function withAuthGuard(api, snapshot) {
    return (code, legacyAllowed) => Array.isArray(snapshot.permissions) || api.usesRbac?.()
        ? api.hasPerm(code, snapshot) : typeof legacyAllowed === 'function' ? legacyAllowed() : legacyAllowed;
}
async function withSubmitLock(page, submit, opening = {}, current = () => true) {
    if (page.data.busy)
        return;
    page.setData({ ...opening, busy: true });
    try {
        await submit();
    }
    finally {
        if (current())
            page.setData({ busy: false });
    }
}
const activeReads = new WeakMap();
function beginPageRead(page) {
    const token = {};
    activeReads.set(page, token);
    return () => activeReads.get(page) === token;
}
function cancelPageRead(page) {
    activeReads.delete(page);
}
