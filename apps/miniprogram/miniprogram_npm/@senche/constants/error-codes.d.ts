export declare const errorCode: {
    readonly scope: "SCOPE";
    readonly sessionRevoked: "SESSION_REVOKED";
    readonly forbidden: "FORBIDDEN";
    readonly invalidArgument: "INVALID_ARGUMENT";
    readonly unavailable: "UNAVAILABLE";
    readonly internalError: "INTERNAL_ERROR";
    readonly conflictVersionMismatch: "CONFLICT_VERSION_MISMATCH";
    readonly readonlyColumnTampered: "READONLY_COLUMN_TAMPERED";
};
export type ErrorCode = typeof errorCode[keyof typeof errorCode];
