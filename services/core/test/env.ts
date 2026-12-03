// Chạy trước mỗi file test (jest setupFiles): trỏ ứng dụng vào DB/Redis test.
import { testUrls } from './test-env';

const u = testUrls();
process.env.DATABASE_URL = u.databaseUrl;
process.env.REDIS_B_URL = u.redisUrl;
process.env.REDIS_A_URL = u.redisAUrl;
// Test PUT ảnh từ trong container nên dùng endpoint nội bộ cho URL presign (dev đặt endpoint công khai cho trình duyệt).
process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT;
