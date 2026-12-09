export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  declare readonly details?: unknown;

  constructor(code: string, message: string, httpStatus: number, details?: unknown) {
    super(message);
    this.code = code;
    this.status = httpStatus;
    if (details !== undefined) this.details = details;
  }
}
