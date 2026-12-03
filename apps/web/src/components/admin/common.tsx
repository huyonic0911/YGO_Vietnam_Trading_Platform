'use client';
import { ApiError } from '@/lib/api';
import { errorText } from '@/messages/vi';

export const msg = (e: unknown) => errorText(e instanceof ApiError ? e.code : undefined);
export const validReason = (r: string) => r.trim().length >= 3;

export function Status({ error, ok }: { error?: string | null; ok?: string | null }) {
  return <>{error && <p role="alert" className="error">{error}</p>}{ok && <p role="status">{ok}</p>}</>;
}
