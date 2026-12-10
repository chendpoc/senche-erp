"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createCloudRequest = createCloudRequest;
const error_codes_1 = require("../constants/error-codes");
function createCloudRequest({ config, initialize, session, describeFailure, retainFirstCloudFailure, }, parse) {
    return async function invoke(action, args, beforeSend) {
        const status = initialize();
        if (status.state !== 'initialized')
            throw new Error(status.message);
        let response;
        beforeSend?.();
        try {
            const data = { action, args };
            const current = session();
            if (current && !action.startsWith('auth.'))
                data.access_token = current.access_token;
            if (config.sourceSha)
                data.sourceSha = config.sourceSha;
            response = await wx.cloud.callFunction({ name: config.functionName, config: { env: config.envId }, data });
        }
        catch (error) {
            const diagnostic = describeFailure(action, error, 'sdk');
            retainFirstCloudFailure(diagnostic);
            const message = diagnostic.kind === 'function-not-found'
                ? '仓库云函数尚未部署，请联系管理员' : '无法连接云仓库，请检查网络后重试';
            throw Object.assign(new Error(message), { diagnostic });
        }
        const result = response?.result;
        function reject(result) {
            const rejected = result?.ok === false;
            const diagnostic = describeFailure(action, {
                code: result && result.code, requestId: response?.requestID || response?.requestId,
            }, rejected ? 'business' : 'protocol');
            if (!rejected || [error_codes_1.errorCode.target, error_codes_1.errorCode.signing, error_codes_1.errorCode.setup, error_codes_1.errorCode.unavailable].includes(result?.code ?? '')) {
                retainFirstCloudFailure(diagnostic);
            }
            throw Object.assign(new Error((result && result.message) || '云仓库返回异常'), {
                code: result && result.code, status: result?.status, diagnostic,
                ...(Number.isFinite(result?.retryAfterSeconds) ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
            });
        }
        if (!result)
            return reject(result);
        return parse(result, reject);
    };
}
