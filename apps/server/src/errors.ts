import { errorCode } from '@senche/constants';
import { Catch, HttpException } from '@nestjs/common';
import type { ExceptionFilter, ArgumentsHost } from '@nestjs/common';
import type { Response } from 'express';
import { AuthError } from '../../../cloudfunctions/sencheWarehouse/postgres/auth.ts';
import { RbacError } from '../../../cloudfunctions/sencheWarehouse/postgres/rbac-access.ts';

@Catch()
export class ApiErrors implements ExceptionFilter {
  catch(error:unknown, host:ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    res.set('Cache-Control','no-store');
    if (error instanceof RbacError || error instanceof AuthError) {
      res.status(error.status).json({ok:false,code:error.code,message:error.message});
    } else if (error instanceof HttpException) {
      const body = error.getResponse();
      res.status(error.getStatus()).json(typeof body === 'object' ? body : {ok:false,message:body});
    } else {
      res.status(500).json({ok:false,code:errorCode.internalError});
    }
  }
}
