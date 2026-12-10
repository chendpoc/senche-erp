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
    bridgeSigningKey: 'WX_BRIDGE_SIGNING_KEY',
    adminUrl: 'SENCHE_ADMIN_URL',
    wechatAppId: 'WX_APP_ID',
};
