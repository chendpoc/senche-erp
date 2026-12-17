import { errorCode } from '@senche/constants';
import { Catch, HttpException } from '@nestjs/common';
import type { ExceptionFilter, ArgumentsHost } from '@nestjs/common';
import type { Response } from 'express';
import { AuthError } from '@senche/database/auth';
import { FlowError } from '@senche/database/flow-fields';
import { RbacError } from '@senche/database/rbac-access';

@Catch()
export class ApiErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    res.set('Cache-Control', 'no-store');
    if (error instanceof RbacError || error instanceof AuthError || error instanceof FlowError) {
      res.locals.errorCode = error.code;
      res.status(error.status).json({ ok: false, code: error.code, message: error.message });
    } else if (error instanceof HttpException) {
      const body = error.getResponse();
      if (
        typeof body === 'object' &&
        'code' in body &&
        typeof body.code === 'string' &&
        /^[A-Z][A-Z0-9_]{0,63}$/.test(body.code)
      )
        res.locals.errorCode = body.code;
      res
        .status(error.getStatus())
        .json(typeof body === 'object' ? body : { ok: false, message: body });
    } else {
      res.locals.errorCode = errorCode.internalError;
      res.status(500).json({ ok: false, code: errorCode.internalError });
    }
  }
}
