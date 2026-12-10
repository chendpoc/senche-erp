// 只放行白名单业务码；其余底层错误码（EPERM、TCB_* 等）一律折成 REJECTED，避免泄漏与误判恢复分支
const PASS_THROUGH_CODES = new Set(['RECEIPT_CONFLICT']);
export const errorResult = (caught: unknown) => {
  const error = caught as { code?: string; message?: string } | null;
  return {
    ok: false,
    code: error?.code && PASS_THROUGH_CODES.has(error.code) ? error.code : 'REJECTED',
    message: error instanceof TypeError
      ? '请求参数有误'
      : (error && typeof error.message === 'string' && error.message) || '请求未完成，请重试',
  };
};
