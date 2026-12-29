import 'reflect-metadata';
import { Controller, Get, Inject, Module, SetMetadata } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AuthController, AuthGuard, AuthService, MeController } from './auth.js';
import { config } from './config.js';
import { Db } from './db.js';
import { FamiliesController } from './families.js';
import { ErrorFilter } from './http.js';
import { ImportController } from './import.js';
import { MoneyController } from './money.js';
import { PlanController, SavingsController } from './plan.js';

@Controller('health')
class HealthController {
  constructor(@Inject(Db) private readonly db: Db) {}
  @SetMetadata('public', true) @Get() async health() { await this.db.ping(); return { ok: true }; }
}

@Module({
  controllers: [HealthController, AuthController, MeController, FamiliesController, PlanController, SavingsController, ImportController, MoneyController],
  providers: [Db, AuthService, { provide: APP_GUARD, useClass: AuthGuard }, { provide: APP_FILTER, useClass: ErrorFilter }],
})
export class AppModule {}

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.use(helmet());
  app.enableCors({ origin: config.webOrigins, credentials: true, allowedHeaders: ['content-type', 'authorization', 'idempotency-key', 'x-client'] });
  app.useBodyParser('json', { limit: '2mb' });
  app.setGlobalPrefix('api/v1');
  if (config.production) app.set('trust proxy', 1); // the host's proxy tells us the visitor's real address, for rate limits
  const page = join(config.webDir, 'index.html');
  if (existsSync(page)) {
    app.useStaticAssets(config.webDir, { index: false, setHeaders: (res, path) => res.setHeader('cache-control', path.includes('_expo') ? 'public, max-age=31536000, immutable' : 'no-cache') });
    app.use((req: Request, res: Response, next: NextFunction) => {
      const isPage = req.method === 'GET' && !req.path.startsWith('/api/') && !req.path.startsWith('/docs') && req.accepts('html') && !/\.\w+$/.test(req.path);
      return isPage ? res.setHeader('cache-control', 'no-cache').sendFile(page) : next();
    });
  }
  app.enableShutdownHooks();
  if (!config.production) SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('FamilyFlow API').setVersion('0.1').addBearerAuth().build()));
  return app;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const app = await createApp();
  await app.listen(config.port, '0.0.0.0');
  console.log(`FamilyFlow server is ready on port ${config.port}`);
}
