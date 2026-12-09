export const errorCode = {
  scope: 'SCOPE',
  sessionRevoked: 'SESSION_REVOKED',
  forbidden: 'FORBIDDEN',
  invalidArgument: 'INVALID_ARGUMENT',
  unavailable: 'UNAVAILABLE',
  internalError: 'INTERNAL_ERROR',
  conflictVersionMismatch: 'CONFLICT_VERSION_MISMATCH',
  readonlyColumnTampered: 'READONLY_COLUMN_TAMPERED',
} as const;

export type ErrorCode = typeof errorCode[keyof typeof errorCode];
