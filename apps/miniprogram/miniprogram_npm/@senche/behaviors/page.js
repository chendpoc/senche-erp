"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withAuthGuard = withAuthGuard;
exports.withSubmitLock = withSubmitLock;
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
