import { randomUUID } from 'node:crypto';
import { officeMime } from '@senche/constants';
import 'reflect-metadata';
import { ApiErrors } from '@/errors.js';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Request, Response, NextFunction } from 'express';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger, LoggerModule } from 'nestjs-pino';
import { fileURLToPath } from 'node:url';
import { RuntimeModule } from './runtime.js';
import { HealthModule } from './health.js';
import { AuthModule } from './auth.module.js';
import { RbacModule } from './rbac.module.js';

import { StageTwoModule } from './stage-two.service.js';
import { UploadModule, attachmentLimit } from './upload.module.js';
import { MasterDataModule } from './master-data.module.js';
import { SampleModule } from './sample.module.js';
import { InboundModule } from './inbound.module.js';
import { QrcodeModule } from './qrcode.module.js';
import { ExcelModule } from './excel.module.js';
import { FlowModule } from './flow.module.js';
import { AuditModule } from './audit.module.js';
import { OperationModule } from './operation.module.js';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        genReqId(_req, res) {
          const traceId = randomUUID();
          res.setHeader('X-Request-Id', traceId);
          return traceId;
        },
        customProps(req, res) {
          if (!res.headersSent) return {};
          const route = (req as Request).route?.path;
          return {
            service: 'server',
            traceId: req.id,
            action: typeof route === 'string' ? route : undefined,
            code: (res as Response).locals?.errorCode,
          };
        },
        customLogLevel(_req, res, err) {
          if (err || res.statusCode >= 500) return 'error';
          return res.statusCode >= 400 ? 'warn' : 'info';
        },
        serializers: {
          req: (req: { method: string }) => ({ method: req.method }),
          res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
          err: () => ({ message: 'Request failed' }),
        },
      },
    }),
    RuntimeModule,
    AuthModule,
    RbacModule,
    StageTwoModule,
    HealthModule,
    FlowModule,
    UploadModule,
    MasterDataModule,
    SampleModule,
    InboundModule,
    QrcodeModule,
    ExcelModule,
    AuditModule,
    OperationModule,
  ],
})
class ServerModule {}

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(ServerModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.useGlobalFilters(new ApiErrors());
  app.setGlobalPrefix('api');
  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.useBodyParser('json', { limit: '16mb' });
  app.useBodyParser('raw', {
    type: ['image/jpeg', 'image/png', 'image/webp', ...Object.values(officeMime)],
    limit: attachmentLimit,
    inflate: false,
  });
  const staticRoot = fileURLToPath(new URL('../../web/dist/', import.meta.url));
  const assets = new Map([
    ['admin', 'admin.js'],
    ['admin-style', 'admin.css'],
    ['antd', 'antd.css'],
  ]);
  app.use('/mini', (req: Request, res: Response, next: NextFunction) => {
    if (!['GET', 'HEAD'].includes(req.method) || req.path !== '/' || req.query.asset === undefined)
      return next();
    const file = typeof req.query.asset === 'string' && assets.get(req.query.asset);
    if (!file) {
      res.sendStatus(404);
      return;
    }
    res.sendFile(file, { root: staticRoot });
  });
  app.useStaticAssets(staticRoot, { prefix: '/mini/' });
  const spec = new DocumentBuilder()
    .setTitle('森澈物料 ERP')
    .setVersion('1')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('api-docs', app, () => SwaggerModule.createDocument(app, spec));
  app.enableShutdownHooks();
  return app;
}
if (import.meta.main) {
  const app = await createApp();
  await app.listen(app.get('SENCHE_RUNTIME').port, '0.0.0.0');
}
