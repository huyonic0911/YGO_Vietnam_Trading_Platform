/** Test chạy trên DB và Redis riêng, tách khỏi dữ liệu dev (ngăn dữ liệu tích lũy làm test sai và test làm bẩn dev). */
export function testUrls(env: NodeJS.ProcessEnv = process.env) {
  const db = new URL(env.DATABASE_URL!);
  const baseName = db.pathname.replace(/^\//, '').replace(/_test$/, '');
  const admin = new URL(db); admin.pathname = '/postgres';
  db.pathname = `/${baseName}_test`;
  const redis = new URL(env.REDIS_B_URL!); redis.pathname = '/1'; // Redis-B logical DB 1; dev dùng DB 0
  const redisA = new URL(env.REDIS_A_URL!); redisA.pathname = '/2'; // Redis-A logical DB 2 cho test
  return { redisAUrl: redisA.toString(), dbName: `${baseName}_test`, databaseUrl: db.toString(), adminUrl: admin.toString(), redisUrl: redis.toString() };
}
