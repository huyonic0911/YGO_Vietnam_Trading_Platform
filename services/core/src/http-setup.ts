import { NestExpressApplication } from '@nestjs/platform-express';
import { INestApplication } from '@nestjs/common';

/** Cấu hình HTTP dùng chung cho API thật và test: không lộ framework qua header. */
export function configureHttp(app: INestApplication) {
  (app as NestExpressApplication).disable('x-powered-by');
}
