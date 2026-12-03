import { z } from 'zod';
import { t } from '@/messages/vi';

// Khớp quy tắc ở backend (services/core/.../auth.controller.ts). Backend vẫn là nguồn kiểm tra chính.
export const registerSchema = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,30}$/, t.validation.usernameFormat),
  password: z.string().min(8, t.validation.passwordShort).max(128, t.validation.passwordLong),
  displayName: z.string().trim().max(60).optional().transform((v) => v || undefined),
  email: z.string().trim().toLowerCase().max(254).optional().transform((v) => v || undefined).pipe(z.string().email(t.validation.emailFormat).optional()),
});

export const loginSchema = z.object({
  username: z.string().trim().min(1, t.validation.required),
  password: z.string().min(1, t.validation.required),
});

export const codeSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, t.validation.codeFormat) });

/** Gom lỗi zod thành { tênTrường: thôngĐiệp } (lấy lỗi đầu tiên mỗi trường). */
export function fieldErrors(err: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of err.issues) out[String(i.path[0] ?? '')] ??= i.message;
  return out;
}
