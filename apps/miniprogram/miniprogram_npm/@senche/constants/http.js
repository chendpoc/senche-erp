"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.environmentKey = exports.sessionCookie = exports.httpHeader = void 0;
exports.httpHeader = {
    idempotencyKey: 'X-Idempotency-Key',
    idempotencyKeyLowercase: 'x-idempotency-key',
};
exports.sessionCookie = {
    access: 'senche_access',
    refresh: 'senche_refresh',
};
exports.environmentKey = {
    cloudbaseApiKey: 'CLOUDBASE_API_KEY',
    phoneBindingSecret: 'SENCHE_PHONE_BINDING_SECRET',
    adminUrl: 'SENCHE_ADMIN_URL',
};
