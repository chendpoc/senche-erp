"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseApiResponse = parseApiResponse;
// Each transport owns its session policy and the diagnostic fields attached to errors.
function parseApiResponse(envelope, onFailure) {
    return envelope.ok ? envelope.data : onFailure(envelope);
}
