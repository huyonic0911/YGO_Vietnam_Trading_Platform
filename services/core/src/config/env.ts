import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().url(),
  REDIS_A_URL: z.string().url(),                     // Redis-A: trạng thái đấu giá (AOF always, noeviction)
  REDIS_B_URL: z.string().url(),
  TOTP_ENC_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'TOTP_ENC_KEY phải là 32 byte mã hóa base64'),
  OAUTH_REDIRECT_BASE: z.string().url().default('http://localhost:3000'), // URL công khai của API (đăng ký với nhà cung cấp)
  WEB_BASE_URL: z.string().url().default('http://localhost:3001'),         // nơi trình duyệt được chuyển về sau OAuth
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  FACEBOOK_APP_ID: z.string().min(1).optional(),
  FACEBOOK_APP_SECRET: z.string().min(1).optional(),
  S3_ENDPOINT: z.string().url(),                       // endpoint server -> S3/R2
  S3_PUBLIC_ENDPOINT: z.string().url().optional(),     // endpoint trình duyệt dùng để PUT (mặc định = S3_ENDPOINT)
  S3_REGION: z.string().default('auto'),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_BUCKET_QUARANTINE: z.string().min(1),
  S3_BUCKET_PUBLIC: z.string().min(1),
  PUBLIC_MEDIA_BASE_URL: z.string().url(),             // domain riêng, không cookie, phục vụ media công khai
  PAYMENT_ENC_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'PAYMENT_ENC_KEY phải là 32 byte mã hóa base64'),
  TURNSTILE_SECRET: z.string().min(1).optional(),
  TRUST_CF_HEADER: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET phải có ít nhất 32 ký tự'),
  ACCESS_TOKEN_TTL_SEC: z.coerce.number().default(900),
  REFRESH_TOKEN_TTL_SEC: z.coerce.number().default(60 * 60 * 24 * 30),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const env = schema.parse(source);
  if (env.NODE_ENV === 'production' && !env.TURNSTILE_SECRET) throw new Error('TURNSTILE_SECRET bắt buộc ở production');
  return env;
}
