// Chạy một lần trước cả bộ test: dựng lại DB test sạch từ migration và xóa Redis test.
import { join } from 'path';
import Redis from 'ioredis';
import { Client } from 'pg';
import { migrate } from '../src/db/migrate';
import { testUrls } from './test-env';

export default async function globalSetup() {
  const u = testUrls();
  if (!/_test$/.test(u.dbName)) throw new Error(`từ chối dựng lại DB không phải DB test: ${u.dbName}`);
  const admin = new Client({ connectionString: u.adminUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${u.dbName}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${u.dbName}"`);
  } finally {
    await admin.end();
  }
  await migrate(u.databaseUrl, join(__dirname, '../../../db/migrations'));
  const redis = new Redis(u.redisUrl);
  await redis.flushdb();
  await redis.quit();
  const a = new Redis(u.redisAUrl);
  await a.flushdb();
  await a.quit();
}
