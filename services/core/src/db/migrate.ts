// Áp dụng db/migrations/*.sql theo thứ tự tên file, mỗi file một transaction.
// Dùng chung bảng schema_migrations với tools/catalog_import/migrate.py.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { loadEnv } from '../config/env';

export async function migrate(databaseUrl: string, dir: string): Promise<string[]> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      await client.query('BEGIN');
      try {
        await client.query(readFileSync(join(dir, f), 'utf8'));
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await client.query('COMMIT');
        applied.push(f);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${f} lỗi: ${(e as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }
  return applied;
}

if (require.main === module) {
  const dir = process.env.MIGRATIONS_DIR ?? join(__dirname, '../../../../db/migrations');
  migrate(loadEnv().DATABASE_URL, dir).then(
    (a) => console.log(a.length ? `đã áp dụng: ${a.join(', ')}` : 'không có migration mới'),
    (e) => {
      console.error(e.message);
      process.exit(1);
    },
  );
}
