import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';

describe('health', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());

  it('GET /health -> ok', () => request(app.getHttpServer()).get('/health').expect(200, { status: 'ok' }));
  it('GET /health/ready -> db up', () =>
    request(app.getHttpServer()).get('/health/ready').expect(200, { status: 'ok', db: 'up' }));
});
